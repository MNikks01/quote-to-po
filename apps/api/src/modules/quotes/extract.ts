import { z } from "zod";

/** What a supplier's quote says, as extracted by Claude or the rule parser. Prices are integer paise. */
export const Extracted = z.object({
  unitPricePaise: z.number().int().positive().max(1e13),
  gstPct: z.number().min(0).max(28).nullable(),
  gstIncluded: z.boolean(),
  leadTimeDays: z.number().int().min(0).max(365).nullable(),
  moq: z.number().positive().max(1e9).nullable(),
  paymentTerms: z.string().max(200),
  validDays: z.number().int().min(0).max(365).nullable(),
});
export type Extracted = z.infer<typeof Extracted>;

const num = (s: string) => Number(s.replaceAll(",", ""));
const RUPEE = String.raw`(?:₹|rs\.?|inr)`;

/**
 * A deterministic parser for the way Indian suppliers usually write quotes ("Rate ₹ 412/kg + GST 18%, delivery in
 * 10 days, MOQ 500 kg, 30 days credit"). Used when no Anthropic key is set, and as a cross-check. Returns null when
 * no price can be found, so the message goes to review instead of becoming a wrong quote.
 */
export function extractByRules(text: string): Extracted | null {
  const t = text.replace(/\s+/g, " ");
  const price =
    new RegExp(String.raw`${RUPEE}\s*([\d,]+(?:\.\d{1,2})?)\s*(?:\/-)?\s*(?:\/|per\b)`, "i").exec(t) ??
    new RegExp(String.raw`(?:rate|price|quote[d]?)\s*(?:is|of|:|-|@)?\s*${RUPEE}?\s*([\d,]+(?:\.\d{1,2})?)`, "i").exec(t) ??
    new RegExp(String.raw`${RUPEE}\s*([\d,]+(?:\.\d{1,2})?)`, "i").exec(t);
  const rupees = price ? num(price[1]!) : NaN;
  if (!(rupees > 0)) return null;

  const gst = /gst\s*(?:@|:|of)?\s*(\d{1,2}(?:\.\d+)?)\s*%/i.exec(t) ?? /(\d{1,2}(?:\.\d+)?)\s*%\s*gst/i.exec(t);
  const gstIncluded = /(?:incl(?:\.|uding|usive)?(?: of)?|with)\s*gst|gst\s*(?:incl|included|inclusive)/i.test(t);
  const lead =
    /(?:lead time|deliver(?:y|ed)?|dispatch(?:ed)?|supply)[^.]{0,40}?(\d{1,3})\s*(day|week)/i.exec(t) ??
    /(\d{1,3})\s*(day|week)s?\s*(?:lead time|delivery|dispatch)/i.exec(t);
  const moq = /(?:moq|min(?:imum)?\.? order(?: qty| quantity)?)\s*(?:is|of|:|-)?\s*([\d,]+(?:\.\d+)?)/i.exec(t);
  const credit = /(\d{1,3})\s*days?\s*(?:credit|payment)/i.exec(t);
  const valid = /valid(?:ity)?\s*(?:for|till|until|upto)?\s*(\d{1,3})\s*days?/i.exec(t);

  return {
    unitPricePaise: Math.round(rupees * 100),
    gstPct: gst ? Number(gst[1]) : null,
    gstIncluded,
    leadTimeDays: lead ? Number(lead[1]) * (lead[2]!.toLowerCase() === "week" ? 7 : 1) : null,
    moq: moq ? num(moq[1]!) : null,
    paymentTerms: credit ? `${credit[1]} days credit` : /advance/i.test(t) ? "advance" : "",
    validDays: valid ? Number(valid[1]) : null,
  };
}

/** The RFQ a message is about: an explicit "RFQ-12" reference, else the only open RFQ whose item the text names. */
export function matchRfq(text: string, open: { id: number; item: string }[]): number | null {
  const ref = /\bRFQ\s*[-#]?\s*(\d{1,12})\b/i.exec(text);
  if (ref) return open.find((r) => r.id === Number(ref[1]))?.id ?? null;
  const lower = text.toLowerCase();
  const named = open.filter((r) => lower.includes(r.item.toLowerCase()));
  return named.length === 1 ? named[0]!.id : null;
}
