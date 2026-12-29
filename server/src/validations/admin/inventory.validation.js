import { z } from "zod";
import { objectId } from "../shared.js";

export const createMovementSchema = z
  .object({
    variantId: objectId,
    type: z.enum(["initial", "restock", "sale", "return", "damage", "correction"]),
    quantity: z.number().int().optional(),
    targetStock: z.number().int().nonnegative().optional(),
    expectedStock: z.number().int().nonnegative().optional(),
    requestId: z.uuid().optional(),
    kind: z.literal("other").optional(),
    reference: z.string().trim().max(120).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) =>
      data.targetStock !== undefined
        ? data.type === "correction" &&
          data.expectedStock !== undefined &&
          data.quantity === undefined &&
          Boolean(data.reason)
        : Number.isSafeInteger(data.quantity) && (data.type === "correction" || data.quantity > 0),
    {
      message: "Quantity must be positive (use type 'correction' for manual signed adjustments)",
      path: ["quantity"],
    }
  )
  .refine((data) => data.kind !== "other" || (data.type === "correction" && Boolean(data.reason)), {
    message: "Enter a reason for other adjustments",
    path: ["reason"],
  });
