import { addDays } from "../quotes/compare.js";
import { rupees } from "../quotes/money.js";

export type PoStatus = "draft" | "sent" | "confirmed" | "delivered" | "cancelled";
export type ReminderKind = "confirm" | "delivery_due" | "overdue";

/** Allowed moves; everything else is a 409. A delivered or cancelled PO is final. */
const NEXT: Record<PoStatus, PoStatus[]> = {
  draft: ["sent", "cancelled"],
  sent: ["confirmed", "cancelled"],
  confirmed: ["delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};
export const canMove = (from: PoStatus, to: PoStatus) => NEXT[from].includes(to);

const CONFIRM_AFTER_DAYS = 2;

/**
 * Follow-ups for a PO going out or getting a committed date: chase the confirmation two days after sending, check
 * one day before the due date, escalate the day after. Times are 09:30 IST (04:00 UTC) so they land in work hours.
 */
export function reminderSchedule(sentOn: string, deliveryDue: string): { kind: ReminderKind; dueAt: string }[] {
  const at = (d: string) => `${d}T04:00:00.000Z`;
  return [
    { kind: "confirm", dueAt: at(addDays(sentOn, CONFIRM_AFTER_DAYS)) },
    { kind: "delivery_due", dueAt: at(addDays(deliveryDue, -1)) },
    { kind: "overdue", dueAt: at(addDays(deliveryDue, 1)) },
  ];
}

export interface PoFacts {
  number: string;
  supplierName: string;
  item: string;
  quantity: number;
  unit: string;
  unitPricePaise: number;
  gstPct: number | null;
  gstIncluded: boolean;
  totalPaise: number;
  deliveryDue: string;
  paymentTerms: string;
}

/** The PO as a plain-text document the buyer reviews, then sends from their own mailbox. */
export function poDocument(p: PoFacts, buyer: string, today: string): string {
  const tax = p.gstIncluded ? "inclusive of GST" : `plus GST ${p.gstPct ?? 18}%`;
  return [
    `PURCHASE ORDER ${p.number}`,
    `Date: ${today}`,
    `From: ${buyer}`,
    `To: ${p.supplierName}`,
    "",
    `Item: ${p.item}`,
    `Quantity: ${p.quantity} ${p.unit}`,
    `Rate: ${rupees(p.unitPricePaise)} per ${p.unit}, ${tax}`,
    `Order value (landed): ${rupees(p.totalPaise)}`,
    `Deliver by: ${p.deliveryDue}`,
    `Payment terms: ${p.paymentTerms || "as agreed"}`,
    "",
    "Please confirm this order and the delivery date by reply.",
  ].join("\n");
}

/** A follow-up message for a due reminder, ready to paste into email or WhatsApp. */
export function followUpText(kind: ReminderKind, p: { number: string; supplierName: string; item: string; deliveryDue: string }): string {
  switch (kind) {
    case "confirm":
      return `Hi ${p.supplierName}, following up on ${p.number} for ${p.item}. Please confirm the order and the delivery date of ${p.deliveryDue}.`;
    case "delivery_due":
      return `Hi ${p.supplierName}, ${p.number} for ${p.item} is due tomorrow (${p.deliveryDue}). Please share the dispatch details.`;
    case "overdue":
      return `Hi ${p.supplierName}, ${p.number} for ${p.item} was due on ${p.deliveryDue} and has not arrived. Please send a firm dispatch date today.`;
  }
}

/** A counter-offer that cites the best competing landed price, used when Claude is not configured. */
export function counterTemplate(c: {
  supplierName: string;
  item: string;
  unit: string;
  theirLandedPaise: number;
  bestLandedPaise: number;
  neededBy: string;
}): string {
  const ask = Math.min(c.bestLandedPaise, Math.round(c.theirLandedPaise * 0.95));
  return [
    `Hi ${c.supplierName}, thank you for your quote for ${c.item}.`,
    c.bestLandedPaise < c.theirLandedPaise
      ? `Your landed rate is ${rupees(c.theirLandedPaise)} per ${c.unit}; we have an offer at ${rupees(c.bestLandedPaise)}.`
      : `Your landed rate of ${rupees(c.theirLandedPaise)} per ${c.unit} is our best so far.`,
    `Can you do ${rupees(ask)} per ${c.unit} landed, with delivery by ${c.neededBy}? We can place the PO today.`,
  ].join(" ");
}
