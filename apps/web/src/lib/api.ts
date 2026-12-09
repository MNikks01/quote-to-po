import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const RfqStatus = z.enum(["open", "awarded", "cancelled"]);
export const RfqSchema = z.object({
  id: z.number(),
  ref: z.string(),
  item: z.string(),
  quantity: z.number(),
  unit: z.string(),
  neededBy: z.string(),
  targetPricePaise: z.number().nullable(),
  status: RfqStatus,
  quotes: z.number(),
  createdAt: z.string(),
});
export type Rfq = z.infer<typeof RfqSchema>;
export const RfqListSchema = z.object({ rfqs: z.array(RfqSchema) });

export const ComparisonSchema = z.object({
  rfq: RfqSchema,
  asOf: z.string(),
  recommendedQuoteId: z.number().nullable(),
  rows: z.array(
    z.object({
      id: z.number(),
      supplierName: z.string(),
      unitPricePaise: z.number(),
      gstPct: z.number().nullable(),
      gstIncluded: z.boolean(),
      leadTimeDays: z.number().nullable(),
      moq: z.number().nullable(),
      paymentTerms: z.string(),
      validUntil: z.string().nullable(),
      receivedAt: z.string(),
      landedUnitPaise: z.number(),
      totalPaise: z.number(),
      eta: z.string().nullable(),
      flags: z.array(z.string()),
      rank: z.number().nullable(),
    }),
  ),
});
export type ComparisonRow = z.infer<typeof ComparisonSchema>["rows"][number];

export const MessageStatus = z.enum(["queued", "running", "quoted", "needs_review", "failed"]);
export const MessageSchema = z.object({
  id: z.number(),
  channel: z.enum(["email", "whatsapp"]),
  sender: z.string(),
  senderName: z.string(),
  subject: z.string(),
  body: z.string(),
  receivedAt: z.string(),
  rfqId: z.number().nullable(),
  status: MessageStatus,
  error: z.string().nullable(),
  quoteId: z.number().nullable(),
});
export type Message = z.infer<typeof MessageSchema>;
export const MessageListSchema = z.object({ messages: z.array(MessageSchema) });

export const PoStatus = z.enum(["draft", "sent", "confirmed", "delivered", "cancelled"]);
export const PoSchema = z.object({
  id: z.number(),
  number: z.string(),
  rfqId: z.number(),
  supplierName: z.string(),
  item: z.string(),
  quantity: z.number(),
  unit: z.string(),
  unitPricePaise: z.number(),
  totalPaise: z.number(),
  status: PoStatus,
  deliveryDue: z.string(),
  document: z.string(),
  createdAt: z.string(),
});
export type Po = z.infer<typeof PoSchema>;
export const PoListSchema = z.object({ pos: z.array(PoSchema) });
const ReminderSchema = z.object({
  id: z.number(),
  kind: z.enum(["confirm", "delivery_due", "overdue"]),
  dueAt: z.string(),
  status: z.enum(["pending", "due", "done", "cancelled"]),
});
export const PoDetailSchema = PoSchema.extend({ reminders: z.array(ReminderSchema) });
export const FollowUpListSchema = z.object({
  reminders: z.array(
    ReminderSchema.extend({ poId: z.number(), poNumber: z.string(), supplierName: z.string(), item: z.string(), message: z.string() }),
  ),
});
export const CounterSchema = z.object({ text: z.string(), by: z.enum(["llm", "template"]) });
export const CreatedSchema = z.object({ id: z.number() });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

/** Server-side POST for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method: "POST", body: JSON.stringify(body) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "quantity: Too small: expected number to be >0".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
