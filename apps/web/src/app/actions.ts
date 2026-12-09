"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiPost, CounterSchema, CreatedSchema, Id } from "@/lib/api";

export type FormState = { error: string | null; done: number };
export type CounterState = { error: string | null; text: string | null; by: string | null };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
/** Sends the person back to the page with the API's message, for one-button forms that have no form state. */
const back = (path: string, error: string): never => redirect(`${path}?error=${encodeURIComponent(error.slice(0, 300))}`);

export async function createRfq(prev: FormState, form: FormData): Promise<FormState> {
  const rupees = field(form, "targetPrice");
  const res = await apiPost("/v1/rfqs", {
    item: field(form, "item"),
    quantity: Number(field(form, "quantity")),
    unit: field(form, "unit"),
    neededBy: field(form, "neededBy"),
    ...(rupees ? { targetPricePaise: Math.round(Number(rupees) * 100) } : {}),
  });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/");
  return { error: null, done: prev.done + 1 };
}

export async function counterDraft(_prev: CounterState, form: FormData): Promise<CounterState> {
  const id = Id.safeParse(field(form, "quoteId"));
  if (!id.success) return { error: "Pick a quote", text: null, by: null };
  const res = await apiPost(`/v1/quotes/${id.data}/counter-draft`, {});
  if (!res.ok) return { error: res.error, text: null, by: null };
  const draft = CounterSchema.parse(res.data);
  return { error: null, text: draft.text, by: draft.by };
}

export async function draftPo(form: FormData) {
  const rfqId = Id.parse(field(form, "rfqId"));
  const res = await apiPost(`/v1/rfqs/${rfqId}/po`, { quoteId: Id.parse(field(form, "quoteId")) });
  if (!res.ok) return back(`/rfqs/${rfqId}`, res.error);
  redirect(`/pos/${CreatedSchema.parse(res.data).id}`);
}

export async function assignMessage(form: FormData) {
  const id = Id.parse(field(form, "messageId"));
  const rfqId = Id.safeParse(field(form, "rfqId"));
  if (!rfqId.success) return back("/inbox", "Pick an RFQ");
  const res = await apiPost(`/v1/messages/${id}/assign`, { rfqId: rfqId.data });
  if (!res.ok) return back("/inbox", res.error);
  revalidatePath("/inbox");
}

const Move = z.enum(["sent", "confirmed", "delivered", "cancelled"]);
export async function movePo(form: FormData) {
  const id = Id.parse(field(form, "poId"));
  const committed = field(form, "committedDate");
  const res = await apiPost(`/v1/pos/${id}/status`, {
    status: Move.parse(field(form, "status")),
    ...(committed ? { committedDate: committed } : {}),
  });
  if (!res.ok) return back(`/pos/${id}`, res.error);
  revalidatePath(`/pos/${id}`);
}

export async function reminderDone(form: FormData) {
  const res = await apiPost(`/v1/reminders/${Id.parse(field(form, "reminderId"))}/done`, {});
  if (!res.ok) return back("/follow-ups", res.error);
  revalidatePath("/follow-ups");
}
