import { z } from "zod";
import { objectId } from "../shared.js";

export const addToCartSchema = z.object({
  variantId: objectId,
  quantity: z.number().int().min(1).max(1_000_000),
});

export const updateCartItemSchema = z.object({
  quantity: z.number().int().min(0, "Quantity cannot be negative").max(1_000_000),
});

export const MAX_CART_MERGE_ITEMS = 100;

export const cartLineSchema = addToCartSchema.extend({
  variantId: objectId.transform((id) => id.toLowerCase()),
});

export const cartQuoteSchema = z.object({
  items: z
    .array(cartLineSchema)
    .max(MAX_CART_MERGE_ITEMS)
    .refine(
      (items) => new Set(items.map(({ variantId }) => variantId)).size === items.length,
      "Each variant must appear once"
    ),
});

export const mergeCartSchema = z.object({
  batchId: z.string().trim().min(1).max(128).optional(),
  items: z
    .array(cartLineSchema)
    .max(MAX_CART_MERGE_ITEMS, `Cannot merge more than ${MAX_CART_MERGE_ITEMS} items at once`)
    .default([]),
});
