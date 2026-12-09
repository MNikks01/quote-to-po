import type { Metadata } from "next";
import Link from "next/link";
import { apiGet, configured, PoListSchema } from "@/lib/api";
import { label, rupees } from "@/lib/format";
import { Badge, Empty, NeedsKey, statusTone, Table, Td } from "../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Purchase orders" };

export default async function PosPage() {
  if (!configured()) return <NeedsKey />;
  const pos = (await apiGet("/v1/pos?limit=100", PoListSchema))?.pos ?? [];
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Purchase orders</h1>
      <Table
        head={["PO", "Supplier", "Item", "Order value", "Deliver by", "Status"]}
        empty={pos.length ? undefined : <Empty cols={6}>No POs yet. Draft one from an RFQ&apos;s comparison.</Empty>}
      >
        {pos.map((p) => (
          <tr key={p.id}>
            <Td>
              <Link href={`/pos/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                {p.number}
              </Link>
            </Td>
            <Td>{p.supplierName}</Td>
            <Td>
              {p.item} · {p.quantity} {p.unit}
            </Td>
            <Td className="tabular-nums">{rupees(p.totalPaise)}</Td>
            <Td className="tabular-nums">{p.deliveryDue}</Td>
            <Td>
              <Badge tone={statusTone(p.status)}>{label(p.status)}</Badge>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
