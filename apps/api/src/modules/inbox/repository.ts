import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import type { Extracted } from "../quotes/extract.js";

export type Channel = "email" | "whatsapp";
export type MessageStatus = "queued" | "running" | "quoted" | "needs_review" | "failed";

export interface Message {
  id: number;
  channel: Channel;
  sender: string;
  senderName: string;
  subject: string;
  body: string;
  receivedAt: string;
  rfqId: number | null;
  supplierId: number | null;
  status: MessageStatus;
  attempts: number;
  error: string | null;
  quoteId: number | null;
}

export interface ClaimedMessage {
  id: number;
  owner: number;
  channel: Channel;
  sender: string;
  senderName: string;
  subject: string;
  body: string;
  rfqId: number | null;
  attempts: number;
}

interface Row {
  id: string;
  channel: Channel;
  sender: string;
  sender_name: string;
  subject: string;
  body: string;
  received_at: Date;
  rfq_id: string | null;
  supplier_id: string | null;
  status: MessageStatus;
  attempts: number;
  error: string | null;
  quote_id: string | null;
}

interface ClaimRow {
  id: string;
  api_key_id: string;
  channel: Channel;
  sender: string;
  sender_name: string;
  subject: string;
  body: string;
  rfq_id: string | null;
  attempts: number;
}

const n = (v: string | null) => (v === null ? null : Number(v));
const toMessage = (r: Row): Message => ({
  id: Number(r.id),
  channel: r.channel,
  sender: r.sender,
  senderName: r.sender_name,
  subject: r.subject,
  body: r.body,
  receivedAt: r.received_at.toISOString(),
  rfqId: n(r.rfq_id),
  supplierId: n(r.supplier_id),
  status: r.status,
  attempts: r.attempts,
  error: r.error,
  quoteId: n(r.quote_id),
});

const COLS = `m.id, m.channel, m.sender, m.sender_name, m.subject, m.body, m.received_at, m.rfq_id, m.supplier_id, m.status, m.attempts,
  m.error, q.id AS quote_id`;

export class InboxRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Stores a message once per provider id; a redelivery returns the first copy's id with duplicate: true. */
  async ingest(
    owner: number,
    channel: Channel,
    m: { externalId: string; sender: string; senderName: string; subject: string; body: string; receivedAt: string; rfqId: number | null },
  ): Promise<{ id: number; duplicate: boolean }> {
    const inserted = await this.pool.query<{ id: string }>(
      `INSERT INTO messages (api_key_id, channel, external_id, sender, sender_name, subject, body, received_at, rfq_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (api_key_id, channel, external_id) DO NOTHING RETURNING id`,
      [owner, channel, m.externalId, m.sender, m.senderName, m.subject, m.body, m.receivedAt, m.rfqId],
    );
    if (inserted.rows[0]) return { id: Number(inserted.rows[0].id), duplicate: false };
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM messages WHERE api_key_id = $1 AND channel = $2 AND external_id = $3",
      [owner, channel, m.externalId],
    );
    return { id: Number(rows[0]!.id), duplicate: true };
  }

  async get(owner: number, id: number): Promise<Message | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLS} FROM messages m LEFT JOIN quotes q ON q.message_id = m.id WHERE m.api_key_id = $1 AND m.id = $2`,
      [owner, id],
    );
    return rows[0] && toMessage(rows[0]);
  }

  async list(owner: number, status: MessageStatus | undefined, page: PageQuery): Promise<Message[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLS} FROM messages m LEFT JOIN quotes q ON q.message_id = m.id
       WHERE m.api_key_id = $1 AND ($2::text IS NULL OR m.status = $2) ORDER BY m.id DESC LIMIT $3 OFFSET $4`,
      [owner, status ?? null, page.limit, page.offset],
    );
    return rows.map(toMessage);
  }

  /** Puts a message that needed review back on the queue for the RFQ the buyer picked. */
  async assign(owner: number, id: number, rfqId: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE messages SET rfq_id = $3, status = 'queued', attempts = 0, error = NULL, run_after = now(), locked_until = NULL
       WHERE api_key_id = $1 AND id = $2 AND status IN ('needs_review', 'failed')`,
      [owner, id, rfqId],
    );
    return rowCount === 1;
  }

  /** Leases due messages, plus any whose lease expired (a worker died); SKIP LOCKED keeps workers from double-claiming. */
  async claim(limit: number, leaseMs: number): Promise<ClaimedMessage[]> {
    const { rows } = await this.pool.query<ClaimRow>(
      `WITH due AS (
         SELECT id FROM messages
         WHERE (status = 'queued' AND run_after <= now()) OR (status = 'running' AND locked_until < now())
         ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE messages m SET status = 'running', attempts = m.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE m.id = due.id
       RETURNING m.id, m.api_key_id, m.channel, m.sender, m.sender_name, m.subject, m.body, m.rfq_id, m.attempts`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      owner: Number(r.api_key_id),
      channel: r.channel,
      sender: r.sender,
      senderName: r.sender_name,
      subject: r.subject,
      body: r.body,
      rfqId: n(r.rfq_id),
      attempts: r.attempts,
    }));
  }

  async openRfqs(owner: number): Promise<{ id: number; item: string; quantity: number; unit: string }[]> {
    const { rows } = await this.pool.query<{ id: string; item: string; quantity: string; unit: string }>(
      "SELECT id, item, quantity, unit FROM rfqs WHERE api_key_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 500",
      [owner],
    );
    return rows.map((r) => ({ id: Number(r.id), item: r.item, quantity: Number(r.quantity), unit: r.unit }));
  }

  /** Records the quote and marks the message quoted, in one transaction; a stale attempt whose lease was taken over changes nothing. */
  async saveQuote(m: ClaimedMessage, rfqId: number, supplierId: number, q: Extracted, by: "llm" | "rules"): Promise<void> {
    await transaction(this.pool, async (client) => {
      const { rowCount } = await client.query(
        "UPDATE messages SET status = 'quoted', rfq_id = $2, supplier_id = $3, locked_until = NULL, error = NULL WHERE id = $1 AND status = 'running'",
        [m.id, rfqId, supplierId],
      );
      if (rowCount !== 1) return;
      await client.query(
        `INSERT INTO quotes (message_id, rfq_id, supplier_id, unit_price_paise, gst_pct, gst_included, lead_time_days, moq, payment_terms, valid_until, extracted_by)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10::int IS NULL THEN NULL ELSE received_at::date + $10::int END, $11
         FROM messages WHERE id = $1
         ON CONFLICT (message_id) DO NOTHING`,
        [m.id, rfqId, supplierId, q.unitPricePaise, q.gstPct, q.gstIncluded, q.leadTimeDays, q.moq, q.paymentTerms, q.validDays, by],
      );
    });
  }

  async review(id: number, reason: string, rfqId: number | null, supplierId: number | null): Promise<void> {
    await this.pool.query(
      `UPDATE messages SET status = 'needs_review', error = $2, rfq_id = COALESCE($3, rfq_id), supplier_id = COALESCE($4, supplier_id),
       locked_until = NULL WHERE id = $1 AND status = 'running'`,
      [id, reason, rfqId, supplierId],
    );
  }

  async retry(id: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE messages SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'running'`,
      [id, delayMs, error],
    );
  }

  async fail(id: number, error: string): Promise<void> {
    await this.pool.query("UPDATE messages SET status = 'failed', locked_until = NULL, error = $2 WHERE id = $1 AND status = 'running'", [
      id,
      error,
    ]);
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE status IN ('queued', 'running')");
    return rows[0]!.n;
  }
}
