import { config } from "../config/config.js";

export function qualifiesForPaymentTestShipping({ customerProfile, items, method, subtotalPaise }) {
  const { enabled, userId, productId } = config.paymentTest;
  if (
    !enabled ||
    config.shipping.mode !== "mock" ||
    method !== "prepaid" ||
    !customerProfile?.authUserId ||
    String(customerProfile.authUserId).toLowerCase() !== userId ||
    items.length !== 1 ||
    subtotalPaise !== 100
  )
    return false;

  const [item] = items;
  return (
    item.availability === "available" &&
    item.quantity === 1 &&
    String(item.variant.product._id) === productId
  );
}
