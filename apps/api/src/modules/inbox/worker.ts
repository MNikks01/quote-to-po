import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { LlmError, type Llm } from "../llm/claude.js";
import { extractByRules, matchRfq, type Extracted } from "../quotes/extract.js";
import type { SupplierRepository } from "../suppliers/repository.js";
import type { ClaimedMessage, InboxRepository } from "./repository.js";

export interface InboxWorkerDeps {
  repo: InboxRepository;
  suppliers: SupplierRepository;
  llm: Llm;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
}

/**
 * Turns one supplier message into a quote: finds or creates the supplier, matches the RFQ, extracts the terms with
 * Claude (or the rule parser without a key), and stores the quote. Messages that match no open RFQ or carry no price
 * go to review instead of producing a guess. A retryable model failure goes back on the queue with backoff; once
 * retries run out, or on a non-retryable model error, the rule parser takes over.
 */
export async function processMessage(m: ClaimedMessage, d: InboxWorkerDeps): Promise<void> {
  if (m.attempts > d.maxAttempts) return d.repo.fail(m.id, `gave up after ${d.maxAttempts} attempts`);
  const supplierId = await d.suppliers.forSender(m.owner, m.channel, m.sender, m.senderName);
  const open = await d.repo.openRfqs(m.owner);
  const text = `${m.subject}\n${m.body}`;
  const rfqId = m.rfqId ?? matchRfq(text, open);
  const rfq = open.find((r) => r.id === rfqId);
  if (!rfq) {
    d.metrics.messages.inc({ outcome: "needs_review" });
    const reason = rfqId === null ? "no open RFQ matches this message: assign one" : `RFQ-${rfqId} is not open`;
    return d.repo.review(m.id, reason, rfqId, supplierId);
  }

  let quote: Extracted | null;
  let by: "llm" | "rules" = "rules";
  if (d.llm.enabled) {
    try {
      quote = await d.metrics.track("anthropic", () => d.llm.extractQuote(rfq, text));
      d.metrics.llmCalls.inc({ purpose: "extract", status: "ok" });
      by = "llm";
    } catch (err) {
      if (err instanceof LlmError && err.retryable && m.attempts < d.maxAttempts) {
        d.metrics.llmCalls.inc({ purpose: "extract", status: "retry" });
        return d.repo.retry(m.id, backoffMs(m.attempts, d.random), err.message);
      }
      d.metrics.llmCalls.inc({ purpose: "extract", status: "failed" });
      d.log.error({ err, messageId: m.id }, "extraction by model failed; using the rule parser");
      quote = extractByRules(text);
    }
  } else {
    quote = extractByRules(text);
  }

  if (!quote) {
    d.metrics.messages.inc({ outcome: "needs_review" });
    return d.repo.review(m.id, "no price found in the message", rfq.id, supplierId);
  }
  await d.repo.saveQuote(m, rfq.id, supplierId, quote, by);
  d.metrics.messages.inc({ outcome: "quoted" });
}
