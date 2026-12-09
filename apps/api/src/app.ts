import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { InboxRepository } from "./modules/inbox/repository.js";
import { inboxRoutes } from "./modules/inbox/routes.js";
import { noLlm, type Llm } from "./modules/llm/claude.js";
import { OrderRepository } from "./modules/orders/repository.js";
import { orderRoutes } from "./modules/orders/routes.js";
import { RfqRepository } from "./modules/rfqs/repository.js";
import { rfqRoutes } from "./modules/rfqs/routes.js";
import { RfqService } from "./modules/rfqs/service.js";
import { SupplierRepository } from "./modules/suppliers/repository.js";
import { supplierRoutes } from "./modules/suppliers/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    | "LOG_LEVEL"
    | "RATE_LIMIT_PER_MINUTE"
    | "INGEST_RATE_LIMIT_PER_MINUTE"
    | "LLM_RATE_LIMIT_PER_MINUTE"
    | "TRUST_PROXY"
    | "CORS_ORIGINS"
    | "BUYER_NAME"
  >;
  pool: pg.Pool;
  /** Claude for counter-offer drafts; without it they come from a template. */
  llm?: Llm;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
  /** Today's date (YYYY-MM-DD); a test seam. */
  today?: () => string;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services and domain files, SQL in repositories. */
export function buildApp({ config, pool, llm = noLlm, metrics = createMetrics(), isShuttingDown = () => false, today }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const idem = idempotency(pool);
  const perKey = (limit: number) => perMinute(limit, (_req, res) => `key:${res.locals.apiKeyId}`);
  const rfqs = new RfqRepository(pool);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  // The largest body is one supplier message (20,000 characters).
  app.use(express.json({ limit: "256kb" }));
  app.use(supplierRoutes({ repo: new SupplierRepository(pool), authenticate }));
  app.use(
    rfqRoutes({
      repo: rfqs,
      service: new RfqService(rfqs, llm, metrics, today),
      authenticate,
      idempotency: idem,
      llmLimit: perKey(config.LLM_RATE_LIMIT_PER_MINUTE),
    }),
  );
  app.use(inboxRoutes({ repo: new InboxRepository(pool), rfqs, authenticate, ingestLimit: perKey(config.INGEST_RATE_LIMIT_PER_MINUTE) }));
  app.use(orderRoutes({ repo: new OrderRepository(pool, config.BUYER_NAME), authenticate, idempotency: idem, today }));
  return finish(app);
}
