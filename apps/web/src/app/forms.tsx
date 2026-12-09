"use client";

import { useActionState, useEffect, useRef } from "react";
import { counterDraft, createRfq, type CounterState, type FormState } from "./actions";

export const input = "rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";
export const button =
  "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";

export function NewRfqForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createRfq, { error: null, done: 0 });
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.done) ref.current?.reset();
  }, [state.done]);
  return (
    <form ref={ref} action={action} className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <label className="flex flex-col gap-1 text-sm">
        Item
        <input name="item" required placeholder="MS sheet 2mm" className={`${input} w-56`} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Quantity
        <input name="quantity" type="number" step="any" min="0" required className={`${input} w-24`} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Unit
        <input name="unit" required placeholder="t" className={`${input} w-20`} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Needed by
        <input name="neededBy" type="date" required className={input} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Target ₹/unit (optional)
        <input name="targetPrice" type="number" step="0.01" min="0" className={`${input} w-32`} />
      </label>
      <button disabled={pending} className={button}>
        {pending ? "Creating…" : "Create RFQ"}
      </button>
      {state.error && <p className="w-full text-sm text-red-600">{state.error}</p>}
    </form>
  );
}

export function CounterForm({ quotes }: { quotes: { id: number; label: string }[] }) {
  const [state, action, pending] = useActionState<CounterState, FormData>(counterDraft, { error: null, text: null, by: null });
  return (
    <form action={action} className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Counter-offer to
          <select name="quoteId" className={input}>
            {quotes.map((q) => (
              <option key={q.id} value={q.id}>
                {q.label}
              </option>
            ))}
          </select>
        </label>
        <button disabled={pending} className={button}>
          {pending ? "Drafting…" : "Draft counter-offer"}
        </button>
      </div>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.text && (
        <div className="space-y-1">
          <textarea readOnly rows={4} value={state.text} className={`${input} w-full`} aria-label="Counter-offer draft" />
          <p className="text-xs text-zinc-500">
            {state.by === "llm" ? "Drafted by Claude" : "From the template (Claude is not configured)"}. Copy it into email or WhatsApp.
          </p>
        </div>
      )}
    </form>
  );
}
