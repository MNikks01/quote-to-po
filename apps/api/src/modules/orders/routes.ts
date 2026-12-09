import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { OrderRepository } from "./repository.js";
import { MovePo, NewPo, PoListQuery, ReminderListQuery } from "./schemas.js";

export interface OrderRouteDeps {
  repo: OrderRepository;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
  today?: () => string;
}

const DRAFT_ERRORS = {
  rfq_not_open: [409, "Only an open RFQ can be awarded"],
  quote_not_found: [404, "Quote not found on this RFQ"],
  already_awarded: [409, "This RFQ already has a live PO"],
} as const;

/** PO drafts, their lifecycle, and the follow-ups due on sent orders. The buyer sends the PO from their own mailbox. */
export function orderRoutes({
  repo,
  authenticate,
  idempotency,
  today = () => new Date().toISOString().slice(0, 10),
}: OrderRouteDeps): Router {
  const router = Router();

  router.post("/v1/rfqs/:id/po", authenticate, idempotency, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const body = NewPo.parse(req.body);
    const result = await repo.draft(res.locals.apiKeyId!, id, body.quoteId, body.deliveryDue, today());
    if ("error" in result) {
      const [status, error] = DRAFT_ERRORS[result.error];
      return void res.status(status).json({ error });
    }
    res.status(201).json(result.po);
  });

  router.get("/v1/pos", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { status } = PoListQuery.parse(req.query);
    res.json({ ...page, pos: await repo.list(res.locals.apiKeyId!, status, page) });
  });

  router.get("/v1/pos/:id", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const po = await repo.get(res.locals.apiKeyId!, id);
    if (!po) return void res.status(404).json({ error: "Not found" });
    res.json(po);
  });

  router.post("/v1/pos/:id/status", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const { status, committedDate } = MovePo.parse(req.body);
    const result = await repo.move(res.locals.apiKeyId!, id, status, committedDate, today());
    if ("error" in result)
      return void (result.error === "not_found"
        ? res.status(404).json({ error: "Not found" })
        : res.status(409).json({ error: `A ${result.from} PO cannot become ${status}` }));
    res.json(await repo.get(res.locals.apiKeyId!, id));
  });

  router.get("/v1/reminders", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { status } = ReminderListQuery.parse(req.query);
    res.json({ ...page, status, reminders: await repo.followUps(res.locals.apiKeyId!, status, page) });
  });

  router.post("/v1/reminders/:id/done", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    if (!(await repo.markDone(res.locals.apiKeyId!, id))) return void res.status(404).json({ error: "Not found or already closed" });
    res.status(204).end();
  });

  return router;
}
