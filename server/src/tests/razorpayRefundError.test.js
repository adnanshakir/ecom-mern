import { classifyRazorpayRefundError } from "../utils/razorpayRefundError.js";

test.each([
  [400, "Insufficient balance for the refund", 409, "REFUND_INSUFFICIENT_BALANCE", false],
  [400, "The id provided does not exist", 409, "REFUND_INVALID_PAYMENT", false],
  [400, "The payment has not been captured", 409, "REFUND_PAYMENT_NOT_CAPTURED", false],
  [400, "The payment has already been refunded", 409, "REFUND_ALREADY_REFUNDED", true],
  [400, "The amount must be at least INR 1.00", 422, "REFUND_INVALID_AMOUNT", false],
  [401, "Authentication failed", 503, "REFUND_AUTHENTICATION_FAILED", false],
  [502, "Service unavailable", 503, "REFUND_PROVIDER_UNAVAILABLE", true],
  [409, "A previous request is still in progress", 409, "REFUND_REQUEST_IN_PROGRESS", true],
  [400, "invalid request sent", 422, "REFUND_PROVIDER_REJECTED", false],
])("classifies Razorpay SDK errors (%s %s)", (statusCode, description, status, code, unknown) => {
  const provider = {
    statusCode,
    error: { code: "BAD_REQUEST_ERROR", description, metadata: { private: "secret" } },
  };
  const error = classifyRazorpayRefundError(provider, { write: true });
  expect(error).toMatchObject({ statusCode: status, code, outcomeUnknown: unknown });
  expect(JSON.stringify(error)).not.toContain("secret");
  expect(error.message).not.toBe(description);
});

test("distinguishes a lost refund response from a failed status lookup", () => {
  expect(classifyRazorpayRefundError(undefined, { write: true, timeout: true })).toMatchObject({
    statusCode: 504,
    code: "REFUND_TIMEOUT",
    outcomeUnknown: true,
  });
  expect(classifyRazorpayRefundError(undefined, { write: true })).toMatchObject({
    statusCode: 503,
    code: "REFUND_NETWORK_ERROR",
    outcomeUnknown: true,
  });
  expect(classifyRazorpayRefundError(undefined)).toMatchObject({
    statusCode: 503,
    code: "REFUND_NETWORK_ERROR",
    outcomeUnknown: false,
  });
});
