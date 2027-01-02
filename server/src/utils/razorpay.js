import ApiError from "./apiError.js";
import { config } from "../config/config.js";
import { classifyRazorpayRefundError, refundError } from "./razorpayRefundError.js";

const getRazorpayAuthHeader = (refund = false) => {
  const { keyId, keySecret: secret } = config.razorpay;
  if (config.razorpay.mode === "mock" || !keyId || !secret) {
    throw refund
      ? refundError("REFUND_AUTHENTICATION_FAILED")
      : new ApiError(503, "Payment gateway is not configured");
  }
  return `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`;
};

const razorpayFetch = async (
  url,
  options = {},
  fallbackErrorMessage = "Payment gateway request failed",
  refund = false
) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.razorpay.timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: options.signal ?? controller.signal,
    });
    if (!response.ok) {
      if (!refund) throw new ApiError(502, fallbackErrorMessage);
      let body;
      try {
        body = await response.json();
      } catch {
        controller.signal.throwIfAborted();
      }
      throw classifyRazorpayRefundError(
        { statusCode: response.status, error: body?.error },
        { write: options.method === "POST" }
      );
    }
    return await response.json();
  } catch (error) {
    const timeout =
      error?.name === "AbortError" || error?.name === "TimeoutError" || controller.signal.aborted;
    if (error instanceof ApiError) throw error;
    if (refund) {
      if (error instanceof SyntaxError && !timeout)
        throw refundError("REFUND_OUTCOME_UNKNOWN", { outcomeUnknown: options.method === "POST" });
      throw classifyRazorpayRefundError(undefined, { write: options.method === "POST", timeout });
    }
    if (timeout) throw new ApiError(504, "Payment gateway request timed out");
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

export const createRazorpayOrder = async (amount, receipt) =>
  razorpayFetch(
    "https://api.razorpay.com/v1/orders",
    {
      method: "POST",
      headers: {
        Authorization: getRazorpayAuthHeader(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount, currency: "INR", receipt }),
    },
    "Unable to create payment order"
  );

export const fetchRazorpayPayment = async (razorpayPaymentId, refund = false) =>
  razorpayFetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`,
    {
      headers: {
        Authorization: getRazorpayAuthHeader(refund),
      },
    },
    "Unable to verify payment status",
    refund
  );

const refundPageSize = 10;
export const fetchRazorpayRefunds = async (razorpayPaymentId) => {
  const items = new Map();
  const url = `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refunds`;
  for (let skip = 0; skip <= 100; skip += refundPageSize) {
    const page = await razorpayFetch(
      skip ? `${url}?count=${refundPageSize}&skip=${skip}` : url,
      { headers: { Authorization: getRazorpayAuthHeader(true) } },
      undefined,
      true
    );
    if (!Array.isArray(page?.items) || page.items.some((item) => typeof item?.id !== "string"))
      throw refundError("REFUND_OUTCOME_UNKNOWN");
    for (const item of page.items) items.set(item.id, item);
    if (page.items.length < refundPageSize) return [...items.values()];
  }
  throw refundError("REFUND_OUTCOME_UNKNOWN");
};

export const validateRefund = (refund, paymentId, amount, currency) => {
  if (
    typeof refund?.id !== "string" ||
    !refund.id ||
    refund.payment_id !== paymentId ||
    refund.amount !== amount ||
    (currency && refund.currency && refund.currency !== currency) ||
    !["pending", "processed", "failed"].includes(refund.status)
  ) {
    throw refundError("REFUND_OUTCOME_UNKNOWN");
  }
  return refund;
};

export const getMatchingRazorpayRefund = async (paymentId, amount, refundId) => {
  const collection = await fetchRazorpayRefunds(paymentId);
  const matching = collection.filter(
    (item) => item?.payment_id === paymentId && item.amount === amount
  );
  const existing = refundId && matching.find((item) => item.id === refundId);
  if (refundId && !existing) throw new ApiError(502, "Recorded refund could not be confirmed");
  if (existing && existing.status !== "failed") return validateRefund(existing, paymentId, amount);
  const active = matching.find((item) => item.status !== "failed");
  const refund = active || existing;
  return refund ? validateRefund(refund, paymentId, amount) : null;
};

export const createRazorpayRefund = async (
  razorpayPaymentId,
  amount,
  notes,
  attempt = 0,
  currency = "INR"
) => {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !notes?.orderId) {
    throw refundError("REFUND_INVALID_AMOUNT");
  }
  const refund = await razorpayFetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: getRazorpayAuthHeader(true),
        "Content-Type": "application/json",
        "X-Refund-Idempotency": `order-refund-${notes.orderId}${attempt ? `-${attempt}` : ""}`,
      },
      body: JSON.stringify({ amount, speed: "normal", notes }),
    },
    undefined,
    true
  );
  try {
    return validateRefund(refund, razorpayPaymentId, amount, currency);
  } catch {
    throw refundError("REFUND_OUTCOME_UNKNOWN", { outcomeUnknown: true });
  }
};

export const fetchOrderPayments = (id) =>
  razorpayFetch(
    "https://api.razorpay.com/v1/orders/" + encodeURIComponent(id) + "/payments",
    { headers: { Authorization: getRazorpayAuthHeader() } },
    "Unable to check payment attempts"
  );
