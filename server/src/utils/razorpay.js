import ApiError from "./apiError.js";
import { config } from "../config/config.js";

const getRazorpayAuthHeader = () => {
  const { keyId, keySecret: secret } = config.razorpay;
  if (config.razorpay.mode === "mock" || !keyId || !secret) {
    throw new ApiError(503, "Payment gateway is not configured");
  }
  return `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`;
};

const razorpayFetch = async (
  url,
  options = {},
  fallbackErrorMessage = "Payment gateway request failed"
) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.razorpay.timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: options.signal ?? controller.signal,
    });
    if (!response.ok) {
      throw new ApiError(502, fallbackErrorMessage);
    }
    return await response.json();
  } catch (error) {
    if (
      error?.name === "AbortError" ||
      error?.name === "TimeoutError" ||
      controller.signal.aborted
    ) {
      throw new ApiError(504, "Payment gateway request timed out");
    }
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

export const fetchRazorpayPayment = async (razorpayPaymentId) =>
  razorpayFetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`,
    {
      headers: {
        Authorization: getRazorpayAuthHeader(),
      },
    },
    "Unable to verify payment status"
  );

export const fetchRazorpayRefunds = async (razorpayPaymentId) =>
  razorpayFetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refunds`,
    {
      headers: {
        Authorization: getRazorpayAuthHeader(),
      },
    },
    "Unable to fetch payment refunds"
  );

export const validateRefund = (refund, paymentId, amount) => {
  if (
    !refund?.id ||
    refund.payment_id !== paymentId ||
    refund.amount !== amount ||
    !["pending", "processed", "failed"].includes(refund.status)
  ) {
    throw new ApiError(502, "Payment gateway did not confirm a matching refund");
  }
  return refund;
};

export const getMatchingRazorpayRefund = async (paymentId, amount, refundId) => {
  const collection = await fetchRazorpayRefunds(paymentId);
  if (!Array.isArray(collection?.items)) throw new ApiError(502, "Invalid payment refund response");
  const matching = collection.items.filter(
    (item) => item?.payment_id === paymentId && item.amount === amount
  );
  const existing = refundId && matching.find((item) => item.id === refundId);
  if (refundId && !existing) throw new ApiError(502, "Recorded refund could not be confirmed");
  if (existing && existing.status !== "failed") return validateRefund(existing, paymentId, amount);
  const active = matching.find((item) => item.status !== "failed");
  const refund = active || existing;
  return refund ? validateRefund(refund, paymentId, amount) : null;
};

export const createRazorpayRefund = async (razorpayPaymentId, amount, notes, attempt = 0) => {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !notes?.orderId) {
    throw new ApiError(500, "Invalid refund operation");
  }
  const refund = await razorpayFetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: getRazorpayAuthHeader(),
        "Content-Type": "application/json",
        "X-Refund-Idempotency": `order-refund-${notes.orderId}${attempt ? `-${attempt}` : ""}`,
      },
      body: JSON.stringify({ amount, speed: "normal", notes }),
    },
    "Unable to initiate payment refund"
  );
  return validateRefund(refund, razorpayPaymentId, amount);
};

export const fetchOrderPayments = (id) =>
  razorpayFetch(
    "https://api.razorpay.com/v1/orders/" + encodeURIComponent(id) + "/payments",
    { headers: { Authorization: getRazorpayAuthHeader() } },
    "Unable to check payment attempts"
  );
