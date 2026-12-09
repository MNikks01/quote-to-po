import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { apiGet, ComparisonSchema, configured, Id } from "@/lib/api";
import { label, rupees } from "@/lib/format";
import { draftPo } from "../../actions";
import { button, CounterForm } from "../../forms";
import { Badge, Empty, ErrorNote, NeedsKey, statusTone, Table, Td } from "../../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Compare quotes" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string | string[] }> };

export default async function RfqPage({ params, searchParams }: Props) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const data = await apiGet(`/v1/rfqs/${id.data}/comparison`, ComparisonSchema);
  if (!data) notFound();
  const { rfq, rows } = data;
  const open = rfq.status === "open";
  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          {rfq.ref}: {rfq.item} <Badge tone={statusTone(rfq.status)}>{label(rfq.status)}</Badge>
        </h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          {rfq.quantity} {rfq.unit}, needed by {rfq.neededBy}
          {rfq.targetPricePaise !== null && `, target ${rupees(rfq.targetPricePaise)} per ${rfq.unit}`}. Compared as of {data.asOf}: landed
          cost includes GST, and the ETA counts lead time from today.
        </p>
      </section>
      <ErrorNote error={(await searchParams).error} />
      <Table
        head={["Rank", "Supplier", "Rate", "GST", "Landed / unit", "Order total", "Lead time (ETA)", "MOQ", "Terms", "Notes", ""]}
        empty={rows.length ? undefined : <Empty cols={11}>No quotes yet. Replies that mention {rfq.ref} show up here once read.</Empty>}
      >
        {rows.map((r) => (
          <tr key={r.id} className={r.id === data.recommendedQuoteId ? "bg-emerald-50 dark:bg-emerald-950/30" : ""}>
            <Td className="tabular-nums">
              {r.rank === null ? <Badge tone="bad">not viable</Badge> : r.rank === 1 ? <Badge tone="good">best</Badge> : r.rank}
            </Td>
            <Td className="font-medium">{r.supplierName}</Td>
            <Td className="tabular-nums">{rupees(r.unitPricePaise)}</Td>
            <Td>{r.gstIncluded ? "included" : r.gstPct === null ? "not stated" : `${r.gstPct}%`}</Td>
            <Td className="tabular-nums">{rupees(r.landedUnitPaise)}</Td>
            <Td className="tabular-nums">{rupees(r.totalPaise)}</Td>
            <Td className="tabular-nums">{r.leadTimeDays === null ? "—" : `${r.leadTimeDays} days (${r.eta})`}</Td>
            <Td className="tabular-nums">{r.moq ?? "—"}</Td>
            <Td>{r.paymentTerms || "—"}</Td>
            <Td>
              <ul className="space-y-1 text-xs text-amber-800 dark:text-amber-300">
                {r.flags.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </Td>
            <Td>
              {open && (
                <form action={draftPo}>
                  <input type="hidden" name="rfqId" value={rfq.id} />
                  <input type="hidden" name="quoteId" value={r.id} />
                  <button className={button}>Draft PO</button>
                </form>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      {open && rows.length > 0 && (
        <CounterForm quotes={rows.map((r) => ({ id: r.id, label: `${r.supplierName}: ${rupees(r.landedUnitPaise)} landed` }))} />
      )}
    </div>
  );
}
