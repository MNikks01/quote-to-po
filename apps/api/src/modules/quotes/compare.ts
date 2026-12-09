/** One supplier's quote on an RFQ, as stored. */
export interface QuoteRow {
  id: number;
  supplierId: number;
  supplierName: string;
  unitPricePaise: number;
  gstPct: number | null;
  gstIncluded: boolean;
  leadTimeDays: number | null;
  moq: number | null;
  paymentTerms: string;
  validUntil: string | null;
  receivedAt: string;
}

export interface Comparison extends QuoteRow {
  landedUnitPaise: number;
  totalPaise: number;
  eta: string | null;
  meetsDate: boolean | null;
  meetsMoq: boolean;
  expired: boolean;
  flags: string[];
  rank: number | null;
}

const DEFAULT_GST = 18;
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const addDays = (iso: string, n: number) => new Date(day(iso).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Puts quotes on one basis: landed unit cost with GST (18% assumed and flagged when the quote does not say),
 * order total, whether delivery can meet the need-by date, MOQ and validity. Viable quotes are ranked by total,
 * then by earlier ETA; the others get no rank and say why.
 */
export function compareQuotes(rfq: { quantity: number; neededBy: string }, quotes: QuoteRow[], today: string): Comparison[] {
  const rows = quotes.map((q): Comparison => {
    const flags: string[] = [];
    const gst = q.gstPct ?? DEFAULT_GST;
    if (!q.gstIncluded && q.gstPct === null) flags.push(`GST not stated: ${DEFAULT_GST}% assumed`);
    const landedUnitPaise = q.gstIncluded ? q.unitPricePaise : Math.round(q.unitPricePaise * (1 + gst / 100));
    const eta = q.leadTimeDays === null ? null : addDays(today, q.leadTimeDays);
    const meetsDate = eta === null ? null : eta <= rfq.neededBy.slice(0, 10);
    if (eta === null) flags.push("lead time not stated");
    else if (!meetsDate) flags.push(`arrives ${eta}, after the need-by date`);
    const meetsMoq = q.moq === null || rfq.quantity >= q.moq;
    if (!meetsMoq) flags.push(`MOQ ${q.moq} is above the RFQ quantity`);
    const expired = q.validUntil !== null && q.validUntil.slice(0, 10) < today;
    if (expired) flags.push(`quote expired on ${q.validUntil!.slice(0, 10)}`);
    return {
      ...q,
      landedUnitPaise,
      totalPaise: Math.round(landedUnitPaise * rfq.quantity),
      eta,
      meetsDate,
      meetsMoq,
      expired,
      flags,
      rank: null,
    };
  });
  const viable = rows
    .filter((r) => r.meetsDate !== false && r.meetsMoq && !r.expired)
    .sort((a, b) => a.totalPaise - b.totalPaise || (a.eta ?? "9999").localeCompare(b.eta ?? "9999") || a.id - b.id);
  viable.forEach((r, i) => (r.rank = i + 1));
  return rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.totalPaise - b.totalPaise);
}

export { addDays };
