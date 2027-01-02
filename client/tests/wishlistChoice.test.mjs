import test from "node:test";
import assert from "node:assert/strict";
import { wishlistChoice, purchaseLimits, isPurchasable } from "../src/lib/productVariants.mjs";

test("wishlist uses the cheapest purchasable SKU and its minimum quantity", () => {
  const rows = [
    { price: 5, stock: 2, minPurchaseQuantity: 3 },
    { price: 50, stock: 10 },
    { price: 60, salePrice: 30, stock: 5, minPurchaseQuantity: 4 },
  ];
  const choice = wishlistChoice(rows);
  assert.equal(choice, rows[2]);
  assert.equal(purchaseLimits(choice).minimum, 4);
});

test("a saved selection never silently switches to a different SKU", () => {
  const rows = [
    { _id: "a", price: 40, stock: 1, minPurchaseQuantity: 2 },
    { _id: "b", price: 20, stock: 5 },
  ];
  assert.equal(wishlistChoice(rows, "a"), rows[0]);
  assert.equal(isPurchasable(wishlistChoice(rows, "a")), false);
  assert.equal(wishlistChoice(rows, "gone"), undefined);
});
