import { z } from "zod";

export const NewPo = z.object({
  quoteId: z.number().int().positive(),
  /** Defaults to the RFQ's need-by date. */
  deliveryDue: z.iso.date().optional(),
});

export const PoStatus = z.enum(["draft", "sent", "confirmed", "delivered", "cancelled"]);
export const PoListQuery = z.object({ status: PoStatus.optional() });
export const MovePo = z.object({
  status: PoStatus.exclude(["draft"]),
  /** The delivery date the supplier committed to when confirming; it moves the delivery reminders. */
  committedDate: z.iso.date().optional(),
});
export const ReminderListQuery = z.object({ status: z.enum(["pending", "due", "done", "cancelled"]).default("due") });
