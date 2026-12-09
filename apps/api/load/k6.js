// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=qpo_... apps/api/load/k6.js
// A forwarder pushing supplier replies into the inbox, alongside buyers reading RFQs, comparisons and the inbox.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const AUTH = { headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" } };

export const options = {
  scenarios: {
    ingest: { executor: "constant-arrival-rate", exec: "ingest", rate: 50, timeUnit: "1s", duration: "40s", preAllocatedVUs: 40 },
    buyers: {
      executor: "ramping-vus",
      exec: "read",
      stages: [
        { duration: "10s", target: 50 },
        { duration: "30s", target: 50 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:ingest}": ["p(95)<300"],
    "http_req_duration{scenario:buyers}": ["p(95)<300"],
  },
};

export function setup() {
  const neededBy = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const rfqId = http
    .post(`${BASE}/v1/rfqs`, JSON.stringify({ item: `k6 sheet ${Date.now()}`, quantity: 10, unit: "t", neededBy }), AUTH)
    .json("id");
  return { rfqId };
}

export function ingest(data) {
  const n = `${__VU}-${__ITER}-${Date.now()}`;
  const body = {
    messageId: `<${n}@k6>`,
    from: `s${__VU}@k6.example`,
    subject: `RFQ-${data.rfqId}`,
    text: `Rate Rs. ${60000 + (__ITER % 50) * 100}/t + GST 18%, delivery 7 days`,
  };
  check(http.post(`${BASE}/v1/ingest/email`, JSON.stringify(body), AUTH), { "ingest 202": (r) => r.status === 202 });
}

export function read(data) {
  const res = http.batch([
    ["GET", `${BASE}/v1/rfqs/${data.rfqId}/comparison`, null, AUTH],
    ["GET", `${BASE}/v1/messages?limit=50`, null, AUTH],
    ["GET", `${BASE}/v1/rfqs?status=open&limit=20`, null, AUTH],
    ["GET", `${BASE}/v1/reminders`, null, AUTH],
  ]);
  res.forEach((r, i) => check(r, { [`read ${i} 200`]: (x) => x.status === 200 }));
  sleep(0.5); // think time
}
