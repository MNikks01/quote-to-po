import type { Metadata } from "next";
import Link from "next/link";
import { apiGet, configured, FollowUpListSchema } from "@/lib/api";
import { label, when } from "@/lib/format";
import { reminderDone } from "../actions";
import { button, input } from "../forms";
import { Empty, ErrorNote, NeedsKey, Table, Td } from "../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Follow-ups" };

export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  if (!configured()) return <NeedsKey />;
  const due = (await apiGet("/v1/reminders?status=due&limit=100", FollowUpListSchema))?.reminders ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Follow-ups due</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Chase confirmations, check before due dates and escalate late deliveries. Each one has a message ready to paste into email or
          WhatsApp.
        </p>
      </section>
      <ErrorNote error={(await searchParams).error} />
      <Table
        head={["Due (UTC)", "PO", "Supplier", "Follow-up", "Message", ""]}
        empty={due.length ? undefined : <Empty cols={6}>Nothing due. Follow-ups appear here when a sent PO needs chasing.</Empty>}
      >
        {due.map((r) => (
          <tr key={r.id}>
            <Td className="whitespace-nowrap tabular-nums">{when(r.dueAt)}</Td>
            <Td>
              <Link href={`/pos/${r.poId}`} className="font-medium underline-offset-4 hover:underline">
                {r.poNumber}
              </Link>
            </Td>
            <Td>{r.supplierName}</Td>
            <Td>{label(r.kind)}</Td>
            <Td className="w-[28rem]">
              <textarea readOnly rows={3} value={r.message} aria-label={`Message for ${r.poNumber}`} className={`${input} w-full`} />
            </Td>
            <Td>
              <form action={reminderDone}>
                <input type="hidden" name="reminderId" value={r.id} />
                <button className={button}>Done</button>
              </form>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
