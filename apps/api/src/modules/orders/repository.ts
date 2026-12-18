import type pg from "pg";
import { isUniqueViolation, type PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import { compareQuotes } from "../quotes/compare.js";
import { QUOTE_COLS, toQuote } from "../rfqs/repository.js";
import { canMove, followUpText, poDocument, reminderSchedule, type PoStatus, type ReminderKind } from "./domain.js";

export interface Reminder {
  id: number;
  poId: number;
  kind: ReminderKind;
  dueAt: string;
  status: "pending" | "due" | "done" | "cancelled";
  firedAt: string | null;
}

export interface PurchaseOrder {
  id: number;
  number: string;
  rfqId: number;
  quoteId: number;
  supplierId: number;
  supplierName: string;
  item: string;
  quantity: number;
  unit: string;
  unitPricePaise: number;
  totalPaise: number;
  status: PoStatus;
  deliveryDue: string;
  document: string;
  createdAt: string;
  sentAt: string | null;
  confirmedAt: string | null;
  deliveredAt: string | null;
}

export interface FollowUp extends Reminder {
  poNumber: string;
  supplierName: string;
  item: string;
  deliveryDue: string;
  message: string;
}

interface PoRow {
  id: string;
  rfq_id: string;
  quote_id: string;
  supplier_id: string;
  supplier_name: string;
  item: string;
  quantity: string;
  unit: string;
  unit_price_paise: string;
  total_paise: string;
  status: PoStatus;
  delivery_due: string;
  document: string;
  created_at: Date;
  sent_at: Date | null;
  confirmed_at: Date | null;
  delivered_at: Date | null;
}

interface ReminderRow {
  id: string;
  po_id: string;
  kind: ReminderKind;
  due_at: Date;
  status: Reminder["status"];
  fired_at: Date | null;
}

const iso = (d: Date | null) => d && d.toISOString();
const poNumber = (id: number | string) => `PO-${String(id).padStart(5, "0")}`;
const toPo = (r: PoRow): PurchaseOrder => ({
  id: Number(r.id),
  number: poNumber(r.id),
  rfqId: Number(r.rfq_id),
  quoteId: Number(r.quote_id),
  supplierId: Number(r.supplier_id),
  supplierName: r.supplier_name,
  item: r.item,
  quantity: Number(r.quantity),
  unit: r.unit,
  unitPricePaise: Number(r.unit_price_paise),
  totalPaise: Number(r.total_paise),
  status: r.status,
  deliveryDue: r.delivery_due,
  document: r.document,
  createdAt: r.created_at.toISOString(),
  sentAt: iso(r.sent_at),
  confirmedAt: iso(r.confirmed_at),
  deliveredAt: iso(r.delivered_at),
});
const toReminder = (r: ReminderRow): Reminder => ({
  id: Number(r.id),
  poId: Number(r.po_id),
  kind: r.kind,
  dueAt: r.due_at.toISOString(),
  status: r.status,
  firedAt: iso(r.fired_at),
});

const PO_COLS = `p.id, p.rfq_id, p.quote_id, p.supplier_id, s.name AS supplier_name, r.item, p.quantity, r.unit, p.unit_price_paise, p.total_paise,
  p.status, p.delivery_due::text AS delivery_due, p.document, p.created_at, p.sent_at, p.confirmed_at, p.delivered_at`;
const PO_FROM = "purchase_orders p JOIN suppliers s ON s.id = p.supplier_id JOIN rfqs r ON r.id = p.rfq_id";

export type DraftResult = { po: PurchaseOrder } | { error: "rfq_not_open" | "quote_not_found" | "already_awarded" };
export type MoveResult = { po: PurchaseOrder } | { error: "not_found" | "bad_transition"; from?: PoStatus };

export class OrderRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly buyer: string,
  ) {}

  /**
   * Drafts a PO from one quote and awards the RFQ, in one transaction. The RFQ row is locked so two buyers awarding
   * at once cannot both succeed; the partial unique index on live POs per RFQ backs that up.
   */
  async draft(owner: number, rfqId: number, quoteId: number, deliveryDue: string | undefined, today: string): Promise<DraftResult> {
    try {
      return await transaction(this.pool, async (client) => {
        const rfq = await client.query<{ item: string; quantity: string; unit: string; needed_by: string; status: string }>(
          "SELECT item, quantity, unit, needed_by::text AS needed_by, status FROM rfqs WHERE api_key_id = $1 AND id = $2 FOR UPDATE",
          [owner, rfqId],
        );
        const r = rfq.rows[0];
        if (!r || r.status !== "open") return { error: "rfq_not_open" as const };
        const q = await client.query<Parameters<typeof toQuote>[0]>(
          `SELECT ${QUOTE_COLS} FROM quotes q JOIN suppliers s ON s.id = q.supplier_id JOIN messages m ON m.id = q.message_id
           WHERE q.id = $1 AND q.rfq_id = $2`,
          [quoteId, rfqId],
        );
        if (!q.rows[0]) return { error: "quote_not_found" as const };
        const quote = toQuote(q.rows[0]);
        const quantity = Number(r.quantity);
        const due = deliveryDue ?? r.needed_by;
        const [row] = compareQuotes({ quantity, neededBy: r.needed_by }, [quote], today);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO purchase_orders (api_key_id, rfq_id, quote_id, supplier_id, quantity, unit_price_paise, total_paise, delivery_due, document)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '') RETURNING id`,
          [owner, rfqId, quoteId, quote.supplierId, quantity, quote.unitPricePaise, row!.totalPaise, due],
        );
        const id = ins.rows[0]!.id;
        const document = poDocument(
          {
            number: poNumber(id),
            supplierName: quote.supplierName,
            item: r.item,
            quantity,
            unit: r.unit,
            unitPricePaise: quote.unitPricePaise,
            gstPct: quote.gstPct,
            gstIncluded: quote.gstIncluded,
            totalPaise: row!.totalPaise,
            deliveryDue: due,
            paymentTerms: quote.paymentTerms,
          },
          this.buyer,
          today,
        );
        await client.query("UPDATE purchase_orders SET document = $2 WHERE id = $1", [id, document]);
        await client.query("UPDATE rfqs SET status = 'awarded' WHERE id = $1", [rfqId]);
        const po = await client.query<PoRow>(`SELECT ${PO_COLS} FROM ${PO_FROM} WHERE p.id = $1`, [id]);
        return { po: toPo(po.rows[0]!) };
      });
    } catch (err) {
      if (isUniqueViolation(err)) return { error: "already_awarded" };
      throw err;
    }
  }

  async get(owner: number, id: number): Promise<(PurchaseOrder & { reminders: Reminder[] }) | undefined> {
    const { rows } = await this.pool.query<PoRow>(`SELECT ${PO_COLS} FROM ${PO_FROM} WHERE p.api_key_id = $1 AND p.id = $2`, [owner, id]);
    if (!rows[0]) return undefined;
    const reminders = await this.pool.query<ReminderRow>("SELECT * FROM reminders WHERE po_id = $1 ORDER BY due_at", [id]);
    return { ...toPo(rows[0]), reminders: reminders.rows.map(toReminder) };
  }

  async list(owner: number, status: PoStatus | undefined, page: PageQuery): Promise<PurchaseOrder[]> {
    const { rows } = await this.pool.query<PoRow>(
      `SELECT ${PO_COLS} FROM ${PO_FROM} WHERE p.api_key_id = $1 AND ($2::text IS NULL OR p.status = $2)
       ORDER BY p.id DESC LIMIT $3 OFFSET $4`,
      [owner, status ?? null, page.limit, page.offset],
    );
    return rows.map(toPo);
  }

  /**
   * Moves a PO along draft → sent → confirmed → delivered (or cancelled), with its follow-ups, in one transaction.
   * Sending schedules the reminders; a committed date moves the delivery ones; delivery or cancellation clears them,
   * and cancelling reopens the RFQ for another award.
   */
  async move(
    owner: number,
    id: number,
    to: Exclude<PoStatus, "draft">,
    committedDate: string | undefined,
    today: string,
  ): Promise<MoveResult> {
    return transaction(this.pool, async (client) => {
      const cur = await client.query<{ status: PoStatus; rfq_id: string; delivery_due: string }>(
        "SELECT status, rfq_id, delivery_due::text AS delivery_due FROM purchase_orders WHERE api_key_id = $1 AND id = $2 FOR UPDATE",
        [owner, id],
      );
      const p = cur.rows[0];
      if (!p) return { error: "not_found" as const };
      if (!canMove(p.status, to)) return { error: "bad_transition" as const, from: p.status };
      const stamp = { sent: "sent_at", confirmed: "confirmed_at", delivered: "delivered_at", cancelled: null }[to];
      await client.query(`UPDATE purchase_orders SET status = $2${stamp ? `, ${stamp} = now()` : ""} WHERE id = $1`, [id, to]);
      const due = committedDate ?? p.delivery_due;
      if (committedDate) await client.query("UPDATE purchase_orders SET delivery_due = $2 WHERE id = $1", [id, committedDate]);

      if (to === "sent") {
        for (const r of reminderSchedule(today, due))
          await client.query("INSERT INTO reminders (po_id, kind, due_at) VALUES ($1, $2, $3) ON CONFLICT (po_id, kind) DO NOTHING", [
            id,
            r.kind,
            r.dueAt,
          ]);
      }
      if (to === "confirmed") {
        await client.query("UPDATE reminders SET status = 'done' WHERE po_id = $1 AND kind = 'confirm' AND status IN ('pending', 'due')", [
          id,
        ]);
        if (committedDate)
          for (const r of reminderSchedule(today, due).filter((x) => x.kind !== "confirm"))
            await client.query(
              "UPDATE reminders SET due_at = $3, status = 'pending', fired_at = NULL WHERE po_id = $1 AND kind = $2 AND status IN ('pending', 'due')",
              [id, r.kind, r.dueAt],
            );
      }
      if (to === "delivered" || to === "cancelled")
        await client.query("UPDATE reminders SET status = 'cancelled' WHERE po_id = $1 AND status IN ('pending', 'due')", [id]);
      if (to === "cancelled") await client.query("UPDATE rfqs SET status = 'open' WHERE id = $1 AND status = 'awarded'", [p.rfq_id]);

      const po = await client.query<PoRow>(`SELECT ${PO_COLS} FROM ${PO_FROM} WHERE p.id = $1`, [id]);
      return { po: toPo(po.rows[0]!) };
    });
  }

  async followUps(owner: number, status: Reminder["status"], page: PageQuery): Promise<FollowUp[]> {
    const { rows } = await this.pool.query<ReminderRow & { supplier_name: string; item: string; delivery_due: string }>(
      `SELECT m.*, s.name AS supplier_name, r.item, p.delivery_due::text AS delivery_due
       FROM reminders m JOIN purchase_orders p ON p.id = m.po_id JOIN suppliers s ON s.id = p.supplier_id JOIN rfqs r ON r.id = p.rfq_id
       WHERE p.api_key_id = $1 AND m.status = $2 ORDER BY m.due_at, m.id LIMIT $3 OFFSET $4`,
      [owner, status, page.limit, page.offset],
    );
    return rows.map((r) => {
      const facts = { number: poNumber(r.po_id), supplierName: r.supplier_name, item: r.item, deliveryDue: r.delivery_due };
      return {
        ...toReminder(r),
        poNumber: facts.number,
        supplierName: r.supplier_name,
        item: r.item,
        deliveryDue: r.delivery_due,
        message: followUpText(r.kind, facts),
      };
    });
  }

  async markDone(owner: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE reminders m SET status = 'done' FROM purchase_orders p
       WHERE m.id = $2 AND p.id = m.po_id AND p.api_key_id = $1 AND m.status IN ('pending', 'due')`,
      [owner, id],
    );
    return rowCount === 1;
  }

  /** Reminders whose time has come (as of `at`, default now) become due; idempotent, so any number of workers can run it. */
  async fireDue(at: Date = new Date()): Promise<number> {
    const { rowCount } = await this.pool.query(
      "UPDATE reminders SET status = 'due', fired_at = now() WHERE status = 'pending' AND due_at <= $1",
      [at],
    );
    return rowCount ?? 0;
  }

  async overdue(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM reminders WHERE status = 'due'");
    return rows[0]!.n;
  }
}
