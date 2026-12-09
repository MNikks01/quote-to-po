import type { Metrics } from "../../lib/metrics.js";
import type { Llm } from "../llm/claude.js";
import { compareQuotes, type Comparison } from "../quotes/compare.js";
import { counterTemplate } from "../orders/domain.js";
import type { Rfq, RfqRepository } from "./repository.js";

const today = () => new Date().toISOString().slice(0, 10);

export class RfqService {
  constructor(
    private readonly repo: RfqRepository,
    private readonly llm: Llm,
    private readonly metrics: Metrics,
    private readonly now: () => string = today,
  ) {}

  async comparison(rfq: Rfq): Promise<{ rfq: Rfq; asOf: string; rows: Comparison[]; recommendedQuoteId: number | null }> {
    const asOf = this.now();
    const rows = compareQuotes(rfq, await this.repo.quotes(rfq.id), asOf);
    return { rfq, asOf, rows, recommendedQuoteId: rows.find((r) => r.rank === 1)?.id ?? null };
  }

  /** A counter-offer citing the best viable landed price. Claude writes it when configured; the template otherwise or on failure. */
  async counterDraft(owner: number, quoteId: number): Promise<{ text: string; by: "llm" | "template" } | undefined> {
    const found = await this.repo.quote(owner, quoteId);
    if (!found) return undefined;
    const { rows } = await this.comparison(found.rfq);
    const mine = rows.find((r) => r.id === quoteId)!;
    const best = rows.find((r) => r.rank === 1) ?? mine;
    const facts = {
      supplierName: mine.supplierName,
      item: found.rfq.item,
      unit: found.rfq.unit,
      theirLandedPaise: mine.landedUnitPaise,
      bestLandedPaise: best.landedUnitPaise,
      neededBy: found.rfq.neededBy,
    };
    const template = counterTemplate(facts);
    if (!this.llm.enabled) return { text: template, by: "template" };
    try {
      const text = await this.metrics.track("anthropic", () => this.llm.draftCounter(template));
      this.metrics.llmCalls.inc({ purpose: "counter", status: "ok" });
      return { text, by: "llm" };
    } catch {
      this.metrics.llmCalls.inc({ purpose: "counter", status: "failed" });
      return { text: template, by: "template" };
    }
  }
}
