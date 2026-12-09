import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import type { QuoteRow } from "../quotes/compare.js";
import type { NewRfq } from "./schemas.js";

export type RfqStatus = "open" | "awarded" | "cancelled";

export interface Rfq {
  id: number;
  ref: string;
  item: string;
  quantity: number;
  unit: string;
  neededBy: string;
  targetPricePaise: number | null;
  status: RfqStatus;
  quotes: number;
  createdAt: string;
}

interface RfqRow {
  id: string;
  item: string;
  quantity: string;
  unit: string;
  needed_by: string;
  target_price_paise: string | null;
  status: RfqStatus;
  quotes: number;
  created_at: Date;
}

interface QuoteDbRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  unit_price_paise: string;
  gst_pct: string | null;
  gst_included: boolean;
  lead_time_days: number | null;
  moq: string | null;
  payment_terms: string;
  valid_until: string | null;
  received_at: Date;
}

const toRfq = (r: RfqRow): Rfq => ({
  id: Number(r.id),
  ref: `RFQ-${r.id}`,
  item: r.item,
  quantity: Number(r.quantity),
  unit: r.unit,
  neededBy: r.needed_by,
  targetPricePaise: r.target_price_paise === null ? null : Number(r.target_price_paise),
  status: r.status,
  quotes: r.quotes,
  createdAt: r.created_at.toISOString(),
});

export const toQuote = (r: QuoteDbRow): QuoteRow => ({
  id: Number(r.id),
  supplierId: Number(r.supplier_id),
  supplierName: r.supplier_name,
  unitPricePaise: Number(r.unit_price_paise),
  gstPct: r.gst_pct === null ? null : Number(r.gst_pct),
  gstIncluded: r.gst_included,
  leadTimeDays: r.lead_time_days,
  moq: r.moq === null ? null : Number(r.moq),
  paymentTerms: r.payment_terms,
  validUntil: r.valid_until,
  receivedAt: r.received_at.toISOString(),
});

// Dates come back as YYYY-MM-DD text so no time zone shifts them.
const RFQ_COLS = `r.id, r.item, r.quantity, r.unit, r.needed_by::text AS needed_by, r.target_price_paise, r.status, r.created_at,
  (SELECT count(*)::int FROM quotes q WHERE q.rfq_id = r.id) AS quotes`;
export const QUOTE_COLS = `q.id, q.supplier_id, s.name AS supplier_name, q.unit_price_paise, q.gst_pct, q.gst_included, q.lead_time_days,
  q.moq, q.payment_terms, q.valid_until::text AS valid_until, m.received_at`;

export class RfqRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(owner: number, r: NewRfq): Promise<Rfq> {
    const { rows } = await this.pool.query<{ id: string }>(
      "INSERT INTO rfqs (api_key_id, item, quantity, unit, needed_by, target_price_paise) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [owner, r.item, r.quantity, r.unit, r.neededBy, r.targetPricePaise ?? null],
    );
    return (await this.get(owner, Number(rows[0]!.id)))!;
  }

  async get(owner: number, id: number): Promise<Rfq | undefined> {
    const { rows } = await this.pool.query<RfqRow>(`SELECT ${RFQ_COLS} FROM rfqs r WHERE r.api_key_id = $1 AND r.id = $2`, [owner, id]);
    return rows[0] && toRfq(rows[0]);
  }

  async list(owner: number, status: RfqStatus | undefined, page: PageQuery): Promise<Rfq[]> {
    const { rows } = await this.pool.query<RfqRow>(
      `SELECT ${RFQ_COLS} FROM rfqs r WHERE r.api_key_id = $1 AND ($2::text IS NULL OR r.status = $2)
       ORDER BY r.id DESC LIMIT $3 OFFSET $4`,
      [owner, status ?? null, page.limit, page.offset],
    );
    return rows.map(toRfq);
  }

  async setStatus(owner: number, id: number, from: RfqStatus, to: RfqStatus): Promise<boolean> {
    const { rowCount } = await this.pool.query("UPDATE rfqs SET status = $4 WHERE api_key_id = $1 AND id = $2 AND status = $3", [
      owner,
      id,
      from,
      to,
    ]);
    return rowCount === 1;
  }

  async quotes(rfqId: number): Promise<QuoteRow[]> {
    const { rows } = await this.pool.query<QuoteDbRow>(
      `SELECT ${QUOTE_COLS} FROM quotes q JOIN suppliers s ON s.id = q.supplier_id JOIN messages m ON m.id = q.message_id
       WHERE q.rfq_id = $1 ORDER BY q.id`,
      [rfqId],
    );
    return rows.map(toQuote);
  }

  /** A quote with its RFQ, if both belong to this key. */
  async quote(owner: number, quoteId: number): Promise<{ quote: QuoteRow; rfq: Rfq } | undefined> {
    const { rows } = await this.pool.query<QuoteDbRow & { rfq_id: string }>(
      `SELECT ${QUOTE_COLS}, q.rfq_id FROM quotes q JOIN suppliers s ON s.id = q.supplier_id JOIN messages m ON m.id = q.message_id
       WHERE q.id = $1 AND m.api_key_id = $2`,
      [quoteId, owner],
    );
    const row = rows[0];
    const rfq = row && (await this.get(owner, Number(row.rfq_id)));
    return row && rfq ? { quote: toQuote(row), rfq } : undefined;
  }
}
