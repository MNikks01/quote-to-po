import type { Metadata } from "next";
import Link from "next/link";
import { apiGet, configured, MessageListSchema, MessageStatus, RfqListSchema } from "@/lib/api";
import { label, when } from "@/lib/format";
import { assignMessage } from "../actions";
import { button, input } from "../forms";
import { Badge, Empty, ErrorNote, NeedsKey, statusTone, Table, Td } from "../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox" };

type Props = { searchParams: Promise<{ status?: string; error?: string | string[] }> };

export default async function InboxPage({ searchParams }: Props) {
  if (!configured()) return <NeedsKey />;
  const sp = await searchParams;
  const status = MessageStatus.safeParse(sp.status);
  const q = status.success ? `&status=${status.data}` : "";
  const [messages, rfqs] = await Promise.all([
    apiGet(`/v1/messages?limit=100${q}`, MessageListSchema).then((d) => d?.messages ?? []),
    apiGet("/v1/rfqs?status=open&limit=100", RfqListSchema).then((d) => d?.rfqs ?? []),
  ]);
  const filters = ["all", ...MessageStatus.options];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Supplier inbox</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Email and WhatsApp replies from suppliers. A reply that names no open RFQ, or has no price, waits here for you to assign it.
        </p>
      </section>
      <nav className="flex flex-wrap gap-2 text-sm">
        {filters.map((f) => (
          <Link
            key={f}
            href={f === "all" ? "/inbox" : `/inbox?status=${f}`}
            className={`rounded-full border px-3 py-1 ${(status.success ? status.data : "all") === f ? "border-zinc-900 dark:border-zinc-100" : "border-zinc-300 dark:border-zinc-700"}`}
          >
            {label(f)}
          </Link>
        ))}
      </nav>
      <ErrorNote error={sp.error} />
      <Table
        head={["Received (UTC)", "From", "Message", "RFQ", "Status"]}
        empty={
          messages.length ? undefined : (
            <Empty cols={5}>No messages. Forward supplier replies to POST /v1/ingest/email or /v1/ingest/whatsapp.</Empty>
          )
        }
      >
        {messages.map((m) => (
          <tr key={m.id}>
            <Td className="whitespace-nowrap tabular-nums">{when(m.receivedAt)}</Td>
            <Td>
              <div className="font-medium">{m.senderName || m.sender}</div>
              <div className="text-xs text-zinc-500">
                {m.channel === "whatsapp" ? "WhatsApp" : "Email"} · {m.sender}
              </div>
            </Td>
            <Td className="max-w-md">
              {m.subject && <div className="font-medium">{m.subject}</div>}
              <p className="line-clamp-3 whitespace-pre-line text-zinc-700 dark:text-zinc-300">{m.body}</p>
            </Td>
            <Td>
              {m.rfqId === null ? (
                "—"
              ) : (
                <Link href={`/rfqs/${m.rfqId}`} className="underline-offset-4 hover:underline">
                  RFQ-{m.rfqId}
                </Link>
              )}
            </Td>
            <Td className="space-y-2">
              <Badge tone={statusTone(m.status)}>{label(m.status)}</Badge>
              {m.error && <p className="text-xs text-zinc-500">{m.error}</p>}
              {(m.status === "needs_review" || m.status === "failed") && rfqs.length > 0 && (
                <form action={assignMessage} className="flex gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <select name="rfqId" aria-label="Assign to RFQ" className={input} defaultValue={m.rfqId ?? undefined}>
                    {rfqs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.ref}: {r.item}
                      </option>
                    ))}
                  </select>
                  <button className={button}>Assign</button>
                </form>
              )}
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
