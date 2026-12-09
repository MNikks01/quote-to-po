import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { Rfq, RfqRepository } from "./repository.js";
import { NewRfq, RfqListQuery } from "./schemas.js";
import type { RfqService } from "./service.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** Set by the RFQ ownership check. */
      rfq?: Rfq;
    }
  }
}

export interface RfqRouteDeps {
  repo: RfqRepository;
  service: RfqService;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
  llmLimit: RequestHandler;
}

/** RFQs, the side-by-side comparison of their quotes, and counter-offer drafts. Scoped to the caller's key. */
export function rfqRoutes({ repo, service, authenticate, idempotency, llmLimit }: RfqRouteDeps): Router {
  const router = Router();

  const owned: RequestHandler = async (req, res, next) => {
    const params = IdParams.safeParse(req.params);
    const rfq = params.success ? await repo.get(res.locals.apiKeyId!, params.data.id) : undefined;
    if (!rfq) return void res.status(404).json({ error: "Not found" });
    res.locals.rfq = rfq;
    next();
  };

  router.post("/v1/rfqs", authenticate, idempotency, async (req, res) => {
    res.status(201).json(await repo.create(res.locals.apiKeyId!, NewRfq.parse(req.body)));
  });

  router.get("/v1/rfqs", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { status } = RfqListQuery.parse(req.query);
    res.json({ ...page, rfqs: await repo.list(res.locals.apiKeyId!, status, page) });
  });

  router.get("/v1/rfqs/:id", authenticate, owned, (_req, res) => {
    res.json(res.locals.rfq);
  });

  router.get("/v1/rfqs/:id/comparison", authenticate, owned, async (_req, res) => {
    res.json(await service.comparison(res.locals.rfq!));
  });

  router.post("/v1/rfqs/:id/cancel", authenticate, owned, async (_req, res) => {
    if (!(await repo.setStatus(res.locals.apiKeyId!, res.locals.rfq!.id, "open", "cancelled")))
      return void res.status(409).json({ error: "Only an open RFQ can be cancelled" });
    res.json(await repo.get(res.locals.apiKeyId!, res.locals.rfq!.id));
  });

  router.post("/v1/quotes/:id/counter-draft", authenticate, llmLimit, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const draft = await service.counterDraft(res.locals.apiKeyId!, id);
    if (!draft) return void res.status(404).json({ error: "Not found" });
    res.json(draft);
  });

  return router;
}
