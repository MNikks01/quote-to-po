import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { RfqRepository } from "../rfqs/repository.js";
import type { Channel, InboxRepository } from "./repository.js";
import { Assign, EmailIn, MessageListQuery, WhatsappIn } from "./schemas.js";

export interface InboxRouteDeps {
  repo: InboxRepository;
  rfqs: RfqRepository;
  authenticate: RequestHandler;
  ingestLimit: RequestHandler;
}

/**
 * Ingest from an email forwarder or WhatsApp bridge, plus the inbox the buyer reviews. Ingest answers 202 at once;
 * the worker extracts the quote. Redeliveries of the same provider message id are acknowledged and ignored.
 */
export function inboxRoutes({ repo, rfqs, authenticate, ingestLimit }: InboxRouteDeps): Router {
  const router = Router();

  const ingest =
    (channel: Channel): RequestHandler =>
    async (req, res) => {
      const owner = res.locals.apiKeyId!;
      const m = channel === "email" ? EmailIn.parse(req.body) : WhatsappIn.parse(req.body);
      if (m.rfqId !== undefined && !(await rfqs.get(owner, m.rfqId))) return void res.status(404).json({ error: "RFQ not found" });
      const result = await repo.ingest(owner, channel, {
        externalId: m.messageId,
        sender: m.from,
        senderName: "fromName" in m ? m.fromName : m.profileName,
        subject: "subject" in m ? m.subject : "",
        body: m.text,
        receivedAt: m.receivedAt ?? new Date().toISOString(),
        rfqId: m.rfqId ?? null,
      });
      res.status(result.duplicate ? 200 : 202).json(result);
    };

  router.post("/v1/ingest/email", authenticate, ingestLimit, ingest("email"));
  router.post("/v1/ingest/whatsapp", authenticate, ingestLimit, ingest("whatsapp"));

  router.get("/v1/messages", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { status } = MessageListQuery.parse(req.query);
    res.json({ ...page, messages: await repo.list(res.locals.apiKeyId!, status, page) });
  });

  router.get("/v1/messages/:id", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const message = await repo.get(res.locals.apiKeyId!, id);
    if (!message) return void res.status(404).json({ error: "Not found" });
    res.json(message);
  });

  router.post("/v1/messages/:id/assign", authenticate, async (req, res) => {
    const owner = res.locals.apiKeyId!;
    const { id } = IdParams.parse(req.params);
    const { rfqId } = Assign.parse(req.body);
    const rfq = await rfqs.get(owner, rfqId);
    if (!rfq || rfq.status !== "open") return void res.status(404).json({ error: "Open RFQ not found" });
    if (!(await repo.get(owner, id))) return void res.status(404).json({ error: "Not found" });
    if (!(await repo.assign(owner, id, rfqId)))
      return void res.status(409).json({ error: "Only a message that needs review or failed can be reassigned" });
    res.status(202).json(await repo.get(owner, id));
  });

  return router;
}
