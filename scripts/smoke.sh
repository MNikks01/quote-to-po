#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow end to end without a model key:
# create an RFQ (with an idempotent retry), ingest supplier replies by email and WhatsApp (with a redelivery), wait for
# the worker to read them, check the comparison, draft a PO from the best quote, send it and confirm it.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
field() { sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p" | head -1; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" "${@:3}" -d "$2"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  TAG="$RANDOM$RANDOM"
  NEED=$(date -u -d '+20 days' +%F 2>/dev/null || date -u -v+20d +%F)

  BODY="{\"item\":\"MS sheet 2mm smoke $TAG\",\"quantity\":10,\"unit\":\"t\",\"neededBy\":\"$NEED\"}"
  RFQ=$(post /v1/rfqs "$BODY" -H "idempotency-key: smoke-$TAG" | field id)
  [ -n "$RFQ" ] || fail "create RFQ"
  [ "$(post /v1/rfqs "$BODY" -H "idempotency-key: smoke-$TAG" | field id)" = "$RFQ" ] || fail "idempotent retry created a second RFQ"

  post /v1/ingest/email "{\"messageId\":\"<a-$TAG@smoke>\",\"from\":\"sales-$TAG@shree.example\",\"fromName\":\"Shree Steels\",\"subject\":\"Re: RFQ-$RFQ\",\"text\":\"Rate Rs. 61,000/t + GST 18%. Delivery 7 days. 30 days credit.\"}" >/dev/null || fail "ingest email"
  post /v1/ingest/email "{\"messageId\":\"<b-$TAG@smoke>\",\"from\":\"q-$TAG@bharat.example\",\"fromName\":\"Bharat Metals\",\"subject\":\"RFQ-$RFQ\",\"text\":\"₹ 70,000 per t inclusive of GST, dispatch in 5 days\"}" >/dev/null || fail "ingest email 2"
  WA="{\"messageId\":\"wamid.$TAG\",\"from\":\"+9198$(printf '%08d' "$((TAG % 100000000))")\",\"profileName\":\"Ganesh Traders\",\"text\":\"RFQ-$RFQ will revert with rate tomorrow\"}"
  post /v1/ingest/whatsapp "$WA" >/dev/null || fail "ingest whatsapp"
  post /v1/ingest/whatsapp "$WA" | grep -q '"duplicate":true' || fail "redelivered WhatsApp message was not deduplicated"

  for _ in $(seq 1 30); do
    [ "$(get "/v1/rfqs/$RFQ" | field quotes)" = 2 ] && break
    sleep 1
  done
  CMP=$(get "/v1/rfqs/$RFQ/comparison")
  BEST=$(echo "$CMP" | sed -n 's/.*"recommendedQuoteId":\([0-9]*\).*/\1/p')
  [ -n "$BEST" ] || fail "no recommended quote: $CMP"
  echo "$CMP" | grep -q '"supplierName":"Bharat Metals"[^}]*"rank":1' || fail "Bharat Metals (₹70,000 landed) should rank first: $CMP"
  get "/v1/messages?status=needs_review" | grep -q "wamid.$TAG\|Ganesh Traders" || fail "the price-less WhatsApp reply should need review"

  PO=$(post "/v1/rfqs/$RFQ/po" "{\"quoteId\":$BEST}" | field id)
  [ -n "$PO" ] || fail "draft PO"
  [ "$(status -X POST "$BASE/v1/rfqs/$RFQ/po" "${AUTH[@]}" -d "{\"quoteId\":$BEST}")" = 409 ] || fail "second PO on one RFQ"
  post "/v1/pos/$PO/status" '{"status":"sent"}' | grep -o '"kind":"[a-z_]*"' | grep -c kind | grep -q 3 || fail "sending should schedule 3 follow-ups"
  post "/v1/pos/$PO/status" "{\"status\":\"confirmed\",\"committedDate\":\"$NEED\"}" | grep -q '"status":"confirmed"' || fail "confirm PO"
fi
echo "smoke ok: $BASE"
