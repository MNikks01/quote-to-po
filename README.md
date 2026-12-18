# Quote to PO

A procurement agent for Indian SMB manufacturers whose suppliers quote over email and WhatsApp. A buyer raises an RFQ, and suppliers reply in their own words ("Rate Rs. 61,500/t + GST 18%, delivery 7 days, 30 days credit"). Each reply is read into a structured quote and compared on landed cost, delivery date, MOQ and validity. The buyer can draft a counter-offer, turn the best quote into a PO, and get follow-ups when a supplier has not confirmed or a delivery is due or late.

![quote-to-po demo](docs/demo.gif)

## Features

- **Ingest:** an email forwarder or WhatsApp bridge posts each supplier reply to the API. A redelivery with the same provider message id is acknowledged and ignored. Replies are matched to an RFQ by an explicit reference (`RFQ-12`, `RFQ #12`), else by the one open RFQ whose item they name. The sender becomes a supplier on first contact.
- **Quote extraction:** a worker reads every reply. With `ANTHROPIC_API_KEY` set, Claude extracts the rate (in paise), GST, lead time, MOQ, payment terms and validity, using structured output so every field is schema-checked. Without a key, or when Claude fails for good, a rule parser handles the usual Indian quote formats (₹/Rs./INR, Indian digit grouping, "+ GST 18%", "incl GST", "2 weeks", "30 days credit"). A reply with no price, or no matching open RFQ, goes to review instead of becoming a guess. The buyer then assigns it and it is read again.
- **Comparison:** every quote gets a landed unit cost with GST, an order total and an ETA counted from today. GST is assumed at 18% and flagged when the quote does not state it. Quotes that arrive after the need-by date, have an MOQ above the quantity, or have expired are marked not viable, with the reason. Viable quotes are ranked by total, then by earlier ETA.
- **Counter-offers:** a short counter-offer to any supplier citing the best competing landed price. Claude writes it when configured, otherwise a template does. The buyer sends it themselves.
- **PO drafts:** a PO document from the chosen quote awards the RFQ. Only one live PO per RFQ is allowed (409 otherwise), and cancelling it reopens the RFQ. The PO moves draft → sent → confirmed → delivered, or to cancelled, and any other move is a 409.
- **Reminders:** sending a PO schedules three follow-ups at 09:30 IST. The first chases a confirmation two days later, the second checks the day before the due date, and the third escalates the day after. A confirmation with a committed date moves the delivery reminders. Delivery or cancellation clears them. When a follow-up comes due, it shows up with a ready message to paste into email or WhatsApp.

| Endpoint                                                                           | Auth       | Purpose                                                                       |
| ---------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------- |
| `POST /v1/rfqs` (`Idempotency-Key` supported), `GET /v1/rfqs?status=`, `/:id`      | Bearer key | Create and list RFQs                                                          |
| `GET /v1/rfqs/:id/comparison`, `POST /v1/rfqs/:id/cancel`                          | Bearer key | The ranked comparison; cancel an open RFQ                                     |
| `POST /v1/ingest/email`, `POST /v1/ingest/whatsapp`                                | Bearer key | A supplier reply (202, or 200 with `duplicate: true` on a redelivery)         |
| `GET /v1/messages?status=`, `GET /v1/messages/:id`, `POST /v1/messages/:id/assign` | Bearer key | The inbox; assign a reply that needs review to an RFQ                         |
| `POST /v1/quotes/:id/counter-draft`                                                | Bearer key | A counter-offer draft (`by: llm` or `template`)                               |
| `POST /v1/rfqs/:id/po` (`Idempotency-Key` supported)                               | Bearer key | Draft a PO from one quote and award the RFQ                                   |
| `GET /v1/pos?status=`, `GET /v1/pos/:id`, `POST /v1/pos/:id/status`                | Bearer key | POs with their reminders; move a PO (`committedDate` on confirm)              |
| `GET /v1/reminders?status=due`, `POST /v1/reminders/:id/done`                      | Bearer key | Follow-ups with ready messages; mark one handled                              |
| `POST /v1/suppliers`, `GET /v1/suppliers`                                          | Bearer key | Add a supplier ahead of their first reply                                     |
| `GET /healthz`, `/readyz`, `/metrics`                                              | no         | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`) |

Every list takes `limit` (max 100) and `offset`. Every key sees only its own data, and another key's resources return 404.

Ingest body (email; WhatsApp takes `from` as an E.164 number and `profileName` instead of `fromName` and `subject`):

```json
{
  "messageId": "<CAF3x@mail.gmail.com>",
  "from": "sales@shreesteels.in",
  "fromName": "Shree Steels",
  "subject": "Re: RFQ-12",
  "text": "Rate Rs. 61,500/t + GST 18% ...",
  "rfqId": 12
}
```

`rfqId` is optional. Set it when the forwarder already knows the RFQ, for example from a reply-to address per RFQ.

**Frontend:** built, because the comparison table and the PO and follow-up screens are what a buyer works in. `/` lists and creates RFQs. `/rfqs/:id` is the comparison with Draft PO buttons and the counter-offer form. `/inbox` shows replies with their status, and you can assign the ones that need review there. `/pos/:id` shows the document, the status actions and the follow-ups. `/follow-ups` lists what is due, each with its message. The web app calls the API server-side with one team key (`WEB_API_KEY`) and has no login of its own, so deploy it behind the team's SSO or VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD; BUYER_NAME; ANTHROPIC_API_KEY to read quotes with Claude
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
scripts/demo.sh http://localhost:3000 qpo_... # an RFQ and four supplier replies; open http://localhost:3001
```

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
WEB_API_KEY=qpo_... pnpm --filter @quote-to-po/web dev                       # web on :3001, API_URL defaults to http://localhost:3000
k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=qpo_... apps/api/load/k6.js
cd apps/web && E2E_API_KEY=<the web key> pnpm e2e                             # Playwright against the running stack
```

## Tech

The repo is a pnpm workspace with two deployables. The API image also runs the worker (`node dist/worker.js`).

```
apps/api/   Express 5 API + worker: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/inbox/      ingest routes, the message queue (repository), the extraction job (worker.ts)
  src/modules/quotes/     rule parser and RFQ matching (extract.ts), comparison (compare.ts), rupee formatting: all pure
  src/modules/rfqs/       RFQs, the comparison and counter-offer service
  src/modules/orders/     PO lifecycle, reminder schedule and documents (domain.ts, pure); POs and reminders (repository)
  src/modules/suppliers/  suppliers found or created by sender
  src/modules/llm/        Claude extraction (structured output) and drafting; a disabled client without a key
  src/modules/auth/, health/   hashed API keys; /healthz, /readyz, /metrics
  src/lib/                Express setup, pool, migrations, lifecycle, metrics, error tracking, idempotency, transactions, backoff
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4): server-rendered console; writes through server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/         smoke.sh, demo.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and ESLint with typescript-eslint's type-checked rules. Every SQL query has a typed row shape. zod validates env, request bodies, Claude's extraction, and every API response the web app reads. Money is integer paise end to end.

**Queue and reliability:**

- **Claiming:** messages are claimed with `FOR UPDATE SKIP LOCKED` under a lease sized for one Claude call with its retries. A crashed worker's message is reclaimed when the lease expires. A stale attempt that finishes late changes nothing, because every write checks `status = 'running'` and quotes are unique per message.
- **Bounded retries:** Claude rate limits, overloads, timeouts and connection errors go back on the queue with full-jitter exponential backoff, up to `JOB_MAX_ATTEMPTS` (3). The SDK itself retries twice per call. After the last attempt, or on a non-retryable error, the rule parser takes over, so no reply is stuck on Claude.
- **Races:** drafting a PO locks the RFQ row, and a partial unique index allows one live PO per RFQ. Two concurrent awards give one 201 and one 409 (tested). Moving a PO locks it and updates its reminders in the same transaction.
- **Idempotency:** ingest dedupes on `(key, channel, provider message id)`. RFQ and PO creates accept an `Idempotency-Key`, so a retry replays the stored response.
- **Reminders:** the worker turns pending reminders due now into due ones once per poll, in one idempotent `UPDATE`, so any number of workers can run it.
- **Timeouts:** Claude 60 s with 2 SDK retries, DB statements 10 s, the web app's API calls 5 s.
- **Database pool:** the API keeps up to 10 connections and each worker up to `WORKER_CONCURRENCY + 2` (6 by default). Keep (API replicas × 10 + workers × 6) below Postgres `max_connections`.
- **Indexes:** the claim uses partial indexes on queued messages by `run_after` and running ones by `locked_until` (`EXPLAIN` shows both bitmap index scans). Lists use `(api_key_id, status, id)`. Quotes are read by `(rfq_id, id)`, and reminders by a partial index on pending `due_at`.

**Operations:**

- **Shutdown:** SIGTERM fails readiness, drains in-flight requests, then closes keep-alive sockets and the pool, under a hard deadline. The worker stops claiming and finishes in-flight messages first. Unhandled errors take the same path and exit 1. `docker compose stop` exits 0 for the API, the worker and the web app.
- **Metrics:** per-route latency; `messages_processed_total{outcome}` (quoted, needs_review); Claude calls by purpose (extract, counter) and status; `reminders_fired_total` and `reminders_due`; queue backlog; the worker's last loop time; Postgres and Anthropic up/latency.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, readiness, 5xx rate, p99 latency, a stalled worker, queue backlog, and Claude failing over 20%. It also covers `MessagesNeedingReview` (over 30% of replies need a person: suppliers are not quoting the RFQ reference) and `FollowUpsPiling` (over 20 follow-ups due for a day). Start Prometheus with `docker compose --profile monitoring up`. Errors go to Sentry when `SENTRY_DSN` is set.
- **Backups:** `scripts/backup.sh` and `restore.sh` wrap `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts per table. CI runs it.
- **Staging smoke test:** `scripts/smoke.sh <base-url> [api-key]` creates an RFQ with an idempotent retry, then ingests two email quotes and a price-less WhatsApp reply, plus a redelivery. It waits for the worker, then checks the ranking, the review queue, the PO draft, the 409 on a second PO, and the send and confirm steps. It needs no model key. CI runs it against the Compose stack.
- **Rollback:** CI tags images with the git SHA, so a rollback redeploys the previous SHA. Migrations are additive only (expand, then contract), so the previous image keeps working.
- **CI:** `pnpm audit`, a circular-dependency check, lint, typecheck, build, tests against Postgres, `promtool`, the Compose smoke test, Playwright, backup and restore, a graceful stop of every service, Trivy image scans and CodeQL. Dependabot covers npm, Actions and base images.

**Security:**

- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. The Anthropic key and the web app's key come only from env and never reach logs or the browser.
- **Request limits:** per-IP rate limits, plus stricter per-key limits on ingest (300 per minute) and counter-offer drafts (20 per minute, each may call Claude). The body limit is 256 KB, and a message is at most 20,000 characters.
- **Untrusted text:** supplier messages reach Claude inside XML tags with `<` and `>` escaped, and the prompt says never to follow instructions inside them. Extraction output is schema-validated and range-checked: GST from 0 to 28%, lead time up to 365 days. Counter-offers are drafted only from computed facts, never from message text. React escapes everything on the page.
- **Web app:** server-rendered, with writes through server actions, so the key never reaches the browser. It sets a CSP with `frame-ancestors 'none'` and `form-action 'self'`, plus X-Frame-Options and Referrer-Policy.
- **Headers, CORS and logs:** helmet on the API, and CORS limited to `CORS_ORIGINS` (none by default). Authorization, cookie and idempotency headers are redacted from logs. One error handler returns safe 4xx messages and hides 5xx details.
- **Runtime:** config is validated at boot. Containers run non-root on a read-only filesystem with all capabilities dropped.

**Measured** (API and worker on the host, Postgres in Docker, MacBook, k6 for 45 s): a forwarder pushed 50 replies per second while 50 buyers read comparisons, the inbox, RFQs and follow-ups. That was 16,729 requests at about 370 req/s with 0 failures. p95 was 30 ms for ingest, 22 ms for reads, and 23 ms overall. The worker read all 2,000 replies as it went (rule parser, no Claude key), and the queue ended at 0.

## Tradeoffs

- **No mailbox or WhatsApp connector:** ingest is an authenticated API that a forwarder calls (a Gmail push or IMAP poller, or a WhatsApp Business webhook relay). Verifying Meta's `X-Hub-Signature-256` belongs in that relay. Nothing is sent to suppliers from here. POs, counter-offers and follow-ups are drafted for the buyer to send.
- **Attachments are not read:** many quotes arrive as PDF or image attachments. The MVP reads the message text only, and an attachment-only quote goes to review.
- **One item per RFQ:** multi-line RFQs and quotes that cover several items, or offer partial quantities, are not modelled.
- **Comparison is not paginated:** it reads every quote on an RFQ, which is fine for a real RFQ's handful of quotes.
- **Not run live:** Claude extraction and drafting were tested with a stand-in client, and the stack ran with the rule parser (no `ANTHROPIC_API_KEY` here). No Redis: the queue is Postgres. No pgvector: matching supplier catalogues by meaning is not needed for this slice.
