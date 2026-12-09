import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";

export interface Supplier {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

interface Row {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  created_at: Date;
}

const toSupplier = (r: Row): Supplier => ({
  id: Number(r.id),
  name: r.name,
  email: r.email,
  phone: r.phone,
  createdAt: r.created_at.toISOString(),
});

/** Sender addresses are normalised so the same supplier is found again: emails lower-cased, phones digits only. */
export const normEmail = (s: string) => s.trim().toLowerCase();
export const normPhone = (s: string) => s.replace(/\D/g, "");

export class SupplierRepository {
  constructor(private readonly pool: pg.Pool | pg.PoolClient) {}

  /** Creates a supplier, or returns null when its email or phone is already on file for this key. */
  async create(owner: number, s: { name: string; email?: string | undefined; phone?: string | undefined }): Promise<Supplier | null> {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO suppliers (api_key_id, name, email, phone) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING id, name, email, phone, created_at`,
      [owner, s.name, s.email ? normEmail(s.email) : null, s.phone ? normPhone(s.phone) : null],
    );
    return rows[0] ? toSupplier(rows[0]) : null;
  }

  /** The supplier behind a sender, created on first contact with the sender's display name. */
  async forSender(owner: number, channel: "email" | "whatsapp", sender: string, name: string): Promise<number> {
    const column = channel === "email" ? "email" : "phone";
    const value = channel === "email" ? normEmail(sender) : normPhone(sender);
    // Insert-or-select in one statement; the no-op update makes RETURNING yield the existing row on a conflict.
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO suppliers (api_key_id, name, ${column}) VALUES ($1, $2, $3)
       ON CONFLICT (api_key_id, ${column}) WHERE ${column} IS NOT NULL DO UPDATE SET name = suppliers.name
       RETURNING id`,
      [owner, name || value, value],
    );
    return Number(rows[0]!.id);
  }

  async list(owner: number, page: PageQuery): Promise<Supplier[]> {
    const { rows } = await this.pool.query<Row>(
      "SELECT id, name, email, phone, created_at FROM suppliers WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3",
      [owner, page.limit, page.offset],
    );
    return rows.map(toSupplier);
  }
}
