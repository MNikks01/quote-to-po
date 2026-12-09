import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, configured, Id, PoDetailSchema } from "@/lib/api";
import { label, when } from "@/lib/format";
import { movePo } from "../../actions";
import { button, input } from "../../forms";
import { Badge, ErrorNote, NeedsKey, statusTone } from "../../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Purchase order" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string | string[] }> };

const NEXT: Record<string, { to: string; text: string }[]> = {
  draft: [
    { to: "sent", text: "Mark as sent" },
    { to: "cancelled", text: "Cancel" },
  ],
  sent: [{ to: "cancelled", text: "Cancel" }],
  confirmed: [
    { to: "delivered", text: "Mark delivered" },
    { to: "cancelled", text: "Cancel" },
  ],
};

export default async function PoPage({ params, searchParams }: Props) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const po = await apiGet(`/v1/pos/${id.data}`, PoDetailSchema);
  if (!po) notFound();
  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          {po.number} <Badge tone={statusTone(po.status)}>{label(po.status)}</Badge>
        </h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          {po.supplierName} · {po.item} ·{" "}
          <Link href={`/rfqs/${po.rfqId}`} className="underline-offset-4 hover:underline">
            RFQ-{po.rfqId}
          </Link>
        </p>
      </section>
      <ErrorNote error={(await searchParams).error} />
      <div className="grid gap-6 md:grid-cols-[2fr_1fr]">
        <section className="space-y-2">
          <h2 className="font-semibold">Document</h2>
          <pre className="whitespace-pre-wrap rounded-lg border border-zinc-200 p-4 text-sm dark:border-zinc-800">{po.document}</pre>
          <p className="text-xs text-zinc-500">Send it from your own mailbox or WhatsApp, then mark it as sent to start the follow-ups.</p>
        </section>
        <section className="space-y-4">
          <h2 className="font-semibold">Actions</h2>
          <div className="flex flex-wrap gap-2">
            {(NEXT[po.status] ?? []).map((n) => (
              <form key={n.to} action={movePo}>
                <input type="hidden" name="poId" value={po.id} />
                <input type="hidden" name="status" value={n.to} />
                <button className={button}>{n.text}</button>
              </form>
            ))}
          </div>
          {po.status === "sent" && (
            <form action={movePo} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="poId" value={po.id} />
              <input type="hidden" name="status" value="confirmed" />
              <label className="flex flex-col gap-1 text-sm">
                Supplier committed to
                <input type="date" name="committedDate" defaultValue={po.deliveryDue} className={input} />
              </label>
              <button className={button}>Confirm</button>
            </form>
          )}
          <h2 className="font-semibold">Follow-ups</h2>
          <ul className="space-y-2 text-sm">
            {po.reminders.length === 0 && <li className="text-zinc-500">Scheduled once the PO is sent.</li>}
            {po.reminders.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span>
                  {label(r.kind)} · {when(r.dueAt)} UTC
                </span>
                <Badge tone={statusTone(r.status)}>{r.status}</Badge>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
