import { z } from "zod";
import { objectId } from "../shared.js";

export const addToWishlistSchema = z.object({
  productId: objectId,
  variantId: objectId.optional(),
});

export const MAX_WISHLIST_MERGE_ITEMS = 100;

export const mergeWishlistSchema = z.object({
  productIds: z
    .array(objectId)
    .max(
      MAX_WISHLIST_MERGE_ITEMS,
      `Cannot merge more than ${MAX_WISHLIST_MERGE_ITEMS} items at once`
    )
    .default([]),
  preferences: z
    .array(z.object({ productId: objectId, variantId: objectId }))
    .max(MAX_WISHLIST_MERGE_ITEMS)
    .default([]),
});
