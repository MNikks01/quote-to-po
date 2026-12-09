import { Router, type RequestHandler } from "express";
import { PageQuery } from "../../lib/params.js";
import { NewSupplier } from "../rfqs/schemas.js";
import type { SupplierRepository } from "./repository.js";

/** Suppliers are also created on first contact; this lets a buyer add one ahead of time. */
export function supplierRoutes({ repo, authenticate }: { repo: SupplierRepository; authenticate: RequestHandler }): Router {
  const router = Router();
  router.post("/v1/suppliers", authenticate, async (req, res) => {
    const supplier = await repo.create(res.locals.apiKeyId!, NewSupplier.parse(req.body));
    if (!supplier) return void res.status(409).json({ error: "A supplier with this email or phone already exists" });
    res.status(201).json(supplier);
  });
  router.get("/v1/suppliers", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, suppliers: await repo.list(res.locals.apiKeyId!, page) });
  });
  return router;
}
