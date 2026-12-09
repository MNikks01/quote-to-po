import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { InboxRepository } from "../../src/modules/inbox/repository.js";
import { processMessage, type InboxWorkerDeps } from "../../src/modules/inbox/worker.js";
import { LlmError, noLlm, type Llm } from "../../src/modules/llm/claude.js";
import { OrderRepository } from "../../src/modules/orders/repository.js";
import { SupplierRepository } from "../../src/modules/suppliers/repository.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `quotetopo_test_${process.pid}_${Date.now()}`;
const TODAY = "2026-12-08";
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 10_000,
  INGEST_RATE_LIMIT_PER_MINUTE: 10_000,
  LLM_RATE_LIMIT_PER_MINUTE: 10_000,
  TRUST_PROXY: false,
  CORS_ORIGINS: [],
  BUYER_NAME: "Acme Pumps",
};

describe.skipIf(!adminUrl)("quote-to-PO API, extraction queue, comparison, POs and reminders (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let inbox: InboxRepository;
  let orders: OrderRepository;
  let key: string;
  let otherKey: string;
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const post = (url: string, payload: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method: "POST", url, headers: { ...auth(k), ...headers }, payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const deps = (over: Partial<InboxWorkerDeps> = {}): InboxWorkerDeps => ({
    repo: inbox,
    suppliers: new SupplierRepository(pool),
    llm: noLlm,
    metrics: createMetrics(),
    log: { error() {} },
    maxAttempts: 3,
    random: () => 0,
    ...over,
  });
  /** Runs the worker in-process until the queue is empty. */
  const drain = async (d = deps()) => {
    for (let i = 0; i < 50; i++) {
      const items = await inbox.claim(10, 60_000);
      if (!items.length) return;
      await Promise.all(items.map((m) => processMessage(m, d)));
    }
    throw new Error("queue did not drain");
  };
  let seq = 0;
  const rfq = async (item = `MS sheet 2mm lot ${++seq}`, k = key) => {
    const res = await post("/v1/rfqs", { item, quantity: 10, unit: "t", neededBy: "2026-12-20" }, k);
    expect(res.statusCode).toBe(201);
    return Number(res.json().id);
  };
  const email = (rfqId: number, from: string, text: string, k = key) =>
    post("/v1/ingest/email", { messageId: `<${++seq}@mail>`, from, fromName: from.split("@")[0], subject: `Re: RFQ-${rfqId}`, text }, k);

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    // DROP DATABASE ... WITH (FORCE) in afterAll kills any backend still open; don't let that crash the run.
    for (const p of [admin, pool]) p.on("error", () => {});
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql"]);
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    inbox = new InboxRepository(pool);
    orders = new OrderRepository(pool, "Acme Pumps");
    app = buildApp({ config, pool, today: () => TODAY });
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("requires a valid key and scopes everything to it", async () => {
    expect((await inject(app, "/v1/rfqs")).statusCode).toBe(401);
    expect((await get("/v1/rfqs", "qpo_wrong")).statusCode).toBe(401);
    const id = await rfq();
    expect((await get(`/v1/rfqs/${id}`, otherKey)).statusCode).toBe(404);
    expect((await get(`/v1/rfqs/${id}/comparison`, otherKey)).statusCode).toBe(404);
    expect((await post("/v1/ingest/email", { messageId: "<o@x>", from: "a@x.in", text: "Rs 10/kg", rfqId: id }, otherKey)).statusCode).toBe(
      404,
    );
    expect((await post(`/v1/rfqs/${id}/po`, { quoteId: 1 }, otherKey)).statusCode).toBe(409);
    expect((await get("/v1/rfqs", otherKey)).json().rfqs).toEqual([]);
  });

  it("validates input and caps the body size", async () => {
    expect((await post("/v1/rfqs", { item: "x", quantity: -1, unit: "t", neededBy: "soon" })).statusCode).toBe(400);
    expect((await post("/v1/ingest/whatsapp", { messageId: "w1", from: "not-a-phone", text: "hi" })).statusCode).toBe(400);
    expect((await post("/v1/ingest/email", { messageId: "big", from: "a@x.in", text: "x".repeat(300_000) })).statusCode).toBe(413);
    expect((await get("/v1/messages?status=bogus")).statusCode).toBe(400);
  });

  it("runs the main flow: ingest, extract, compare, counter, PO, follow-ups", async () => {
    const id = await rfq("Copper wire 4 sq mm");
    // An idempotent create replays instead of making a second RFQ.
    const again = await post("/v1/rfqs", { item: "x lot", quantity: 1, unit: "kg", neededBy: "2026-12-20" }, key, {
      "idempotency-key": "rfq-once-1",
    });
    expect(
      (
        await post("/v1/rfqs", { item: "x lot", quantity: 1, unit: "kg", neededBy: "2026-12-20" }, key, { "idempotency-key": "rfq-once-1" })
      ).json(),
    ).toEqual(again.json());

    const a = await email(id, "sales@shreesteel.in", "Rate Rs. 61,000/t + GST 18%. Delivery 7 days. 30 days credit.");
    expect(a.statusCode).toBe(202);
    await email(id, "quotes@bharatmetals.in", "₹ 70,000 per t inclusive of GST, dispatch in 5 days, advance");
    const wa = {
      messageId: "wamid.1",
      from: "+91 98450 12345".replace(/\s/g, ""),
      profileName: "Ganesh Traders",
      text: "copper wire 4 sq mm ₹59,000/t +18% GST delivery 30 days",
    };
    expect((await post("/v1/ingest/whatsapp", wa)).statusCode).toBe(202);
    // A redelivered webhook is acknowledged without a second message.
    expect((await post("/v1/ingest/whatsapp", wa)).json()).toMatchObject({ duplicate: true });
    await drain();

    const msgs = (await get("/v1/messages?status=quoted")).json().messages as { quoteId: number }[];
    expect(msgs.length).toBe(3);
    const cmp = (await get(`/v1/rfqs/${id}/comparison`)).json();
    expect(cmp.asOf).toBe(TODAY);
    expect(cmp.rows.map((r: { supplierName: string; rank: number | null }) => [r.supplierName, r.rank])).toEqual([
      ["quotes", 1], // ₹70,000 landed beats ₹71,980
      ["sales", 2],
      ["Ganesh Traders", null], // arrives after the need-by date
    ]);
    const best = cmp.recommendedQuoteId as number;
    const second = cmp.rows[1].id as number;
    expect((await get(`/v1/rfqs/${id}`)).json()).toMatchObject({ quotes: 3, ref: `RFQ-${id}` });

    const counter = await post(`/v1/quotes/${second}/counter-draft`, {});
    expect(counter.json()).toMatchObject({ by: "template" });
    expect(counter.json().text).toContain("we have an offer at ₹70,000.00");

    const po = await post(`/v1/rfqs/${id}/po`, { quoteId: best });
    expect(po.statusCode).toBe(201);
    const poId = Number(po.json().id);
    expect(po.json()).toMatchObject({ status: "draft", totalPaise: 70_000_000, deliveryDue: "2026-12-20" });
    expect(po.json().document).toContain("From: Acme Pumps");
    expect((await post(`/v1/rfqs/${id}/po`, { quoteId: second })).statusCode).toBe(409);
    expect((await get(`/v1/rfqs/${id}`)).json().status).toBe("awarded");

    expect((await post(`/v1/pos/${poId}/status`, { status: "delivered" })).statusCode).toBe(409);
    const sent = await post(`/v1/pos/${poId}/status`, { status: "sent" });
    expect(sent.json().reminders.map((r: { kind: string; dueAt: string }) => [r.kind, r.dueAt])).toEqual([
      ["confirm", "2026-12-10T04:00:00.000Z"],
      ["delivery_due", "2026-12-19T04:00:00.000Z"],
      ["overdue", "2026-12-21T04:00:00.000Z"],
    ]);
    // The confirm reminder comes due: the worker fires it and the follow-up list shows a ready message.
    await pool.query("UPDATE reminders SET due_at = now() - interval '1 minute' WHERE po_id = $1 AND kind = 'confirm'", [poId]);
    expect(await orders.fireDue()).toBe(1);
    expect(await orders.fireDue()).toBe(0);
    const due = (await get("/v1/reminders")).json().reminders;
    expect(due).toHaveLength(1);
    expect(due[0].message).toContain(`Please confirm the order`);
    expect((await get("/v1/reminders", otherKey)).json().reminders).toEqual([]);
    expect((await post(`/v1/reminders/${due[0].id}/done`, {}, otherKey)).statusCode).toBe(404);

    // Confirming with a committed date closes the chase and moves the delivery reminders.
    const confirmed = await post(`/v1/pos/${poId}/status`, { status: "confirmed", committedDate: "2026-12-18" });
    expect(confirmed.json()).toMatchObject({ status: "confirmed", deliveryDue: "2026-12-18" });
    // (the confirm reminder was pulled forward above to make it due)
    expect(
      confirmed
        .json()
        .reminders.map((r: { kind: string; status: string; dueAt: string }) => [
          r.kind,
          r.status,
          r.kind === "confirm" ? "-" : r.dueAt.slice(0, 10),
        ]),
    ).toEqual([
      ["confirm", "done", "-"],
      ["delivery_due", "pending", "2026-12-17"],
      ["overdue", "pending", "2026-12-19"],
    ]);
    const delivered = await post(`/v1/pos/${poId}/status`, { status: "delivered" });
    expect(delivered.json().reminders.map((r: { status: string }) => r.status)).toEqual(["done", "cancelled", "cancelled"]);
  });

  it("sends unmatched and price-less messages to review, and a reassigned one through again", async () => {
    const a = await rfq("Bearing 6204");
    await rfq("Bearing 6205");
    const noRef = await post("/v1/ingest/email", { messageId: "<nr@x>", from: "b@bearings.in", text: "Bearing rate Rs 120/pc, 3 days" });
    const noPrice = await email(a, "c@bearings.in", "Will revert with the rate by tomorrow.");
    await drain();
    const m1 = (await get(`/v1/messages/${noRef.json().id}`)).json();
    expect(m1).toMatchObject({ status: "needs_review", error: "no open RFQ matches this message: assign one", quoteId: null });
    expect((await get(`/v1/messages/${noPrice.json().id}`)).json()).toMatchObject({
      status: "needs_review",
      error: "no price found in the message",
    });
    expect((await post(`/v1/messages/${m1.id}/assign`, { rfqId: a }, otherKey)).statusCode).toBe(404);
    expect((await post(`/v1/messages/${m1.id}/assign`, { rfqId: a })).statusCode).toBe(202);
    await drain();
    expect((await get(`/v1/messages/${m1.id}`)).json()).toMatchObject({ status: "quoted", rfqId: a });
    expect((await post(`/v1/messages/${m1.id}/assign`, { rfqId: a })).statusCode).toBe(409);
  });

  it("extracts with Claude when configured, retries rate limits, and falls back to the rules", async () => {
    const id = await rfq("Hydraulic hose 1/2in");
    let calls = 0;
    let fail = 0;
    const llm: Llm = {
      enabled: true,
      extractQuote() {
        calls++;
        if (fail-- > 0) return Promise.reject(new LlmError("model rate limited", true));
        return Promise.resolve({
          unitPricePaise: 45_000,
          gstPct: 18,
          gstIncluded: false,
          leadTimeDays: 4,
          moq: null,
          paymentTerms: "",
          validDays: 10,
        });
      },
      draftCounter: () => Promise.resolve("Could you do better?"),
    };
    const m = await email(id, "d@hoses.in", "please find quote attached: 450 rupees each");
    await drain(deps({ llm }));
    expect(calls).toBe(1);
    const q = (await get(`/v1/rfqs/${id}/comparison`)).json().rows[0];
    expect(q).toMatchObject({ unitPricePaise: 45_000, validUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string });
    expect((await pool.query("SELECT extracted_by FROM quotes WHERE message_id = $1", [m.json().id])).rows[0]).toEqual({
      extracted_by: "llm",
    });

    // Three rate limits in a row: two retries with backoff, then the rule parser takes the third attempt.
    fail = 3;
    const m2 = await email(id, "e@hoses.in", "Rs 470/pc, delivery 6 days");
    for (let i = 0; i < 3; i++) {
      await pool.query("UPDATE messages SET run_after = now() WHERE id = $1", [m2.json().id]);
      await drain(deps({ llm }));
    }
    expect((await pool.query("SELECT extracted_by, unit_price_paise FROM quotes WHERE message_id = $1", [m2.json().id])).rows[0]).toEqual({
      extracted_by: "rules",
      unit_price_paise: "47000",
    });
  });

  it("lets only one of two concurrent awards win, and a stale worker cannot overwrite a newer attempt", async () => {
    const id = await rfq("Gasket set A");
    await email(id, "f@gaskets.in", "Rs 50/pc, 2 days");
    await email(id, "g@gaskets.in", "Rs 55/pc, 2 days");
    await drain();
    const [q1, q2] = ((await get(`/v1/rfqs/${id}/comparison`)).json().rows as { id: number }[]).map((r) => r.id);
    const results = await Promise.all([post(`/v1/rfqs/${id}/po`, { quoteId: q1 }), post(`/v1/rfqs/${id}/po`, { quoteId: q2 })]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    const id2 = await rfq("Gasket set B");
    const m = await email(id2, "h@gaskets.in", "Rs 60/pc");
    const [stale] = await inbox.claim(1, 60_000);
    expect(stale!.id).toBe(m.json().id);
    // The lease expires and another worker takes the message over; the first one's late save is ignored.
    await pool.query("UPDATE messages SET locked_until = now() - interval '1 second' WHERE id = $1", [stale!.id]);
    const [fresh] = await inbox.claim(1, 60_000);
    await processMessage(fresh!, deps());
    await processMessage(stale!, deps());
    expect((await pool.query("SELECT count(*)::int AS n FROM quotes WHERE message_id = $1", [stale!.id])).rows[0]).toEqual({ n: 1 });
  });

  it("serves health, readiness and metrics, and hides 5xx details", async () => {
    expect((await inject(app, "/healthz")).statusCode).toBe(200);
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    expect((await inject(app, "/metrics")).body).toContain("http_request_duration_seconds");
    const broken = buildApp({ config, pool: { query: () => Promise.reject(new Error("secret db detail")) } as unknown as pg.Pool });
    const res = await inject(broken, { url: "/v1/rfqs", headers: auth(key) });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("secret");
    expect((await inject(broken, "/readyz")).statusCode).toBe(503);
  });
});
