import customerApi from "@/services/storefront/customerAxios";

export const quoteCheckoutRequest = (checkoutItem, signal) =>
  customerApi.post("/customers/payments/quote", checkoutItem ?? {}, { signal });

export const createPaymentOrderRequest = (addressId, checkoutItem, idempotencyKey, quoteId) =>
  customerApi.post(
    "/customers/payments/orders",
    { addressId, ...checkoutItem, quoteId },
    idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined
  );

export const getCustomerOrdersRequest = (signal) =>
  customerApi.get("/customers/payments/orders", { signal, params: { includeAttempts: 1 } });

export const verifyPaymentRequest = (payment) =>
  customerApi.post("/customers/payments/verify", payment);

export const reconcilePaymentRequest = (payment) =>
  customerApi.post("/customers/payments/reconcile", payment);

export const retryPaymentRequest = (id) =>
  customerApi.post("/customers/payments/orders/" + id + "/retry");
