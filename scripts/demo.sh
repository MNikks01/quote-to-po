#!/usr/bin/env bash
# Seeds a demo: an RFQ for 10 t of MS sheet and four supplier replies (two emails, two WhatsApp messages, one of them
# without a price). The worker reads them within a few seconds. Usage: scripts/demo.sh <base-url> <api-key>
set -euo pipefail
BASE="${1:?usage: demo.sh <base-url> <api-key>}"
KEY="${2:?usage: demo.sh <base-url> <api-key>}"
AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" -d "$2"; }
NEED=$(date -u -d '+14 days' +%F 2>/dev/null || date -u -v+14d +%F)
T=$(date +%s)
RFQ=$(post /v1/rfqs "{\"item\":\"MS sheet 2mm IS 2062\",\"quantity\":10,\"unit\":\"t\",\"neededBy\":\"$NEED\",\"targetPricePaise\":6000000}" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
post /v1/ingest/email "{\"messageId\":\"<$T-1@demo>\",\"from\":\"sales@shreesteels.example\",\"fromName\":\"Shree Steels\",\"subject\":\"Re: RFQ-$RFQ MS sheet\",\"text\":\"Dear Sir,\nOur rate is Rs. 61,500/t + GST 18%, ex-works Pune.\nDelivery within 7 days of PO. MOQ 5 t. Payment 30 days credit. Offer valid for 10 days.\"}" >/dev/null
post /v1/ingest/email "{\"messageId\":\"<$T-2@demo>\",\"from\":\"quotes@bharatmetals.example\",\"fromName\":\"Bharat Metals\",\"subject\":\"Quotation RFQ-$RFQ\",\"text\":\"Price ₹ 71,000 per t inclusive of GST, door delivery. Dispatch in 5 days. 50% advance.\"}" >/dev/null
post /v1/ingest/whatsapp "{\"messageId\":\"wamid.$T.3\",\"from\":\"+919845012345\",\"profileName\":\"Ganesh Traders\",\"text\":\"RFQ-$RFQ sheet available. ₹59,000/t +18% GST, delivery 3 weeks\"}" >/dev/null
post /v1/ingest/whatsapp "{\"messageId\":\"wamid.$T.4\",\"from\":\"+919900011122\",\"profileName\":\"Vinayak Steel\",\"text\":\"Sir RFQ-$RFQ will share rate by evening\"}" >/dev/null
echo "seeded RFQ-$RFQ with 4 supplier replies"
