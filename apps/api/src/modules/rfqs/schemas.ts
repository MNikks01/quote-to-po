import { z } from "zod";

const IsoDate = z.iso.date();
export const RfqStatus = z.enum(["open", "awarded", "cancelled"]);

export const NewRfq = z.object({
  item: z.string().trim().min(2).max(200),
  quantity: z.number().positive().max(1e9),
  unit: z.string().trim().min(1).max(20),
  neededBy: IsoDate,
  targetPricePaise: z.number().int().positive().max(1e13).optional(),
});
export type NewRfq = z.infer<typeof NewRfq>;

export const RfqListQuery = z.object({ status: RfqStatus.optional() });

export const NewSupplier = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.email().max(320).optional(),
    phone: z
      .string()
      .regex(/^\+?[\d\s-]{8,20}$/)
      .optional(),
  })
  .refine((s) => s.email ?? s.phone, "email or phone is required");
