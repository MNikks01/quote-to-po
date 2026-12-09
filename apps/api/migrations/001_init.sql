CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- A supplier is matched by the sender's email (lower-cased) or WhatsApp number (digits only).
CREATE TABLE suppliers (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  name        text NOT NULL,
  email       text,
  phone       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX suppliers_email_idx ON suppliers (api_key_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX suppliers_phone_idx ON suppliers (api_key_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX suppliers_owner_idx ON suppliers (api_key_id, id DESC);

-- A request for quotation: one item, a quantity and a need-by date. Suppliers reply by email or WhatsApp.
CREATE TABLE rfqs (
  id                 bigserial PRIMARY KEY,
  api_key_id         bigint NOT NULL REFERENCES api_keys(id),
  item               text NOT NULL,
  quantity           numeric(14, 3) NOT NULL CHECK (quantity > 0),
  unit               text NOT NULL,
  needed_by          date NOT NULL,
  target_price_paise bigint CHECK (target_price_paise > 0),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'awarded', 'cancelled')),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rfqs_owner_idx ON rfqs (api_key_id, status, id DESC);

-- Inbound supplier messages double as the extraction queue (claimed with FOR UPDATE SKIP LOCKED).
CREATE TABLE messages (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  channel       text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  external_id   text NOT NULL,
  sender        text NOT NULL,
  sender_name   text NOT NULL DEFAULT '',
  subject       text NOT NULL DEFAULT '',
  body          text NOT NULL,
  received_at   timestamptz NOT NULL,
  rfq_id        bigint REFERENCES rfqs(id),
  supplier_id   bigint REFERENCES suppliers(id),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'quoted', 'needs_review', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, channel, external_id)
);
CREATE INDEX messages_owner_idx ON messages (api_key_id, status, id DESC);
CREATE INDEX messages_queued_idx ON messages (run_after) WHERE status = 'queued';
CREATE INDEX messages_running_idx ON messages (locked_until) WHERE status = 'running';

-- One quote per message; prices are integer paise.
CREATE TABLE quotes (
  id                bigserial PRIMARY KEY,
  message_id        bigint NOT NULL UNIQUE REFERENCES messages(id),
  rfq_id            bigint NOT NULL REFERENCES rfqs(id),
  supplier_id       bigint NOT NULL REFERENCES suppliers(id),
  unit_price_paise  bigint NOT NULL CHECK (unit_price_paise > 0),
  gst_pct           numeric(5, 2),
  gst_included      boolean NOT NULL DEFAULT false,
  lead_time_days    int CHECK (lead_time_days >= 0),
  moq               numeric(14, 3),
  payment_terms     text NOT NULL DEFAULT '',
  valid_until       date,
  extracted_by      text NOT NULL CHECK (extracted_by IN ('llm', 'rules')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX quotes_rfq_idx ON quotes (rfq_id, id);

CREATE TABLE purchase_orders (
  id                bigserial PRIMARY KEY,
  api_key_id        bigint NOT NULL REFERENCES api_keys(id),
  rfq_id            bigint NOT NULL REFERENCES rfqs(id),
  quote_id          bigint NOT NULL REFERENCES quotes(id),
  supplier_id       bigint NOT NULL REFERENCES suppliers(id),
  quantity          numeric(14, 3) NOT NULL,
  unit_price_paise  bigint NOT NULL,
  total_paise       bigint NOT NULL,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'confirmed', 'delivered', 'cancelled')),
  delivery_due      date NOT NULL,
  document          text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  confirmed_at      timestamptz,
  delivered_at      timestamptz
);
-- One live PO per RFQ; a cancelled PO frees the RFQ for another award.
CREATE UNIQUE INDEX purchase_orders_rfq_idx ON purchase_orders (rfq_id) WHERE status <> 'cancelled';
CREATE INDEX purchase_orders_owner_idx ON purchase_orders (api_key_id, status, id DESC);

-- Follow-ups on a sent PO: chase the confirmation, check before the due date, escalate when overdue.
CREATE TABLE reminders (
  id         bigserial PRIMARY KEY,
  po_id      bigint NOT NULL REFERENCES purchase_orders(id),
  kind       text NOT NULL CHECK (kind IN ('confirm', 'delivery_due', 'overdue')),
  due_at     timestamptz NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'due', 'done', 'cancelled')),
  fired_at   timestamptz,
  UNIQUE (po_id, kind)
);
CREATE INDEX reminders_pending_idx ON reminders (due_at) WHERE status = 'pending';
CREATE INDEX reminders_po_idx ON reminders (po_id);
