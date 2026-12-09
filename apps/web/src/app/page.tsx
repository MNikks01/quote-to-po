import Link from "next/link";
import { apiGet, configured, RfqListSchema } from "@/lib/api";
import { label, rupees } from "@/lib/format";
import { NewRfqForm } from "./forms";
import { Badge, Empty, NeedsKey, statusTone, Table, Td } from "./ui";

export const dynamic = "force-dynamic";

export default async function RfqsPage() {
  if (!configured()) return <NeedsKey />;
  const rfqs = (await apiGet("/v1/rfqs?limit=100", RfqListSchema))?.rfqs ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Requests for quotation</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Send suppliers the RFQ reference (for example RFQ-12) and forward their email and WhatsApp replies here. Each reply is read into a
          quote, and the quotes are compared on landed cost, delivery date, MOQ and validity.
        </p>
      </section>
      <NewRfqForm />
      <Table
        head={["RFQ", "Item", "Quantity", "Needed by", "Target", "Quotes", "Status"]}
        empty={rfqs.length ? undefined : <Empty cols={7}>No RFQs yet. Create one above.</Empty>}
      >
        {rfqs.map((r) => (
          <tr key={r.id}>
            <Td>
              <Link href={`/rfqs/${r.id}`} className="font-medium underline-offset-4 hover:underline">
                {r.ref}
              </Link>
            </Td>
            <Td>{r.item}</Td>
            <Td className="tabular-nums">
              {r.quantity} {r.unit}
            </Td>
            <Td className="tabular-nums">{r.neededBy}</Td>
            <Td className="tabular-nums">{r.targetPricePaise === null ? "—" : rupees(r.targetPricePaise)}</Td>
            <Td className="tabular-nums">{r.quotes}</Td>
            <Td>
              <Badge tone={statusTone(r.status)}>{label(r.status)}</Badge>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
