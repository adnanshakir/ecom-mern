import ApiError from "./apiError.js";

const errors = {
  REFUND_INSUFFICIENT_BALANCE: [409, "Refund failed — insufficient Razorpay balance"],
  REFUND_INVALID_PAYMENT: [409, "The payment reference could not be verified"],
  REFUND_PAYMENT_NOT_CAPTURED: [409, "Razorpay has not confirmed payment capture"],
  REFUND_ALREADY_REFUNDED: [409, "Razorpay reports a refund. Check its status in Razorpay."],
  REFUND_INVALID_AMOUNT: [422, "The refund amount could not be verified"],
  REFUND_AUTHENTICATION_FAILED: [503, "The payment connection needs attention"],
  REFUND_PROVIDER_UNAVAILABLE: [503, "Razorpay is temporarily unavailable"],
  REFUND_NETWORK_ERROR: [503, "The connection to Razorpay was interrupted"],
  REFUND_TIMEOUT: [504, "Razorpay did not respond in time"],
  REFUND_REQUEST_IN_PROGRESS: [409, "Razorpay is still handling the previous refund request"],
  REFUND_OUTCOME_UNKNOWN: [502, "Razorpay has not confirmed the refund outcome"],
  REFUND_PROVIDER_REJECTED: [422, "Razorpay rejected the refund. Review the payment in Razorpay."],
  REFUND_PROCESSING_FAILED: [409, "Razorpay could not complete the refund"],
};

export function refundError(code, details = {}) {
  const [status, message] = errors[code];
  return Object.assign(new ApiError(status, message, code), details);
}

const providerCodes = new Set([
  "BAD_REQUEST_ERROR",
  "GATEWAY_ERROR",
  "SERVER_ERROR",
  "AUTHENTICATION_ERROR",
  "UNAUTHORIZED_ERROR",
  "FORBIDDEN_ERROR",
]);
const providerReasons = new Set([
  "input_validation_failed",
  "insufficient_balance",
  "payment_not_captured",
  "payment_already_refunded",
  "invalid_payment_id",
  "invalid_refund_amount",
  "authentication_failed",
  "server_error",
]);

export function classifyRazorpayRefundError(
  { statusCode, error } = {},
  { write = false, timeout = false } = {}
) {
  const { code, reason, description, field } = error ?? {};
  const detail = [reason, description]
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase()
    .replaceAll("_", " ");
  let classification;
  if (timeout || statusCode === 408) classification = "REFUND_TIMEOUT";
  else if (!statusCode) classification = "REFUND_NETWORK_ERROR";
  else if (
    statusCode >= 500 ||
    statusCode === 429 ||
    code === "GATEWAY_ERROR" ||
    code === "SERVER_ERROR"
  )
    classification = "REFUND_PROVIDER_UNAVAILABLE";
  else if (
    [401, 403].includes(statusCode) ||
    /authentication|unauthori[sz]ed|invalid (api |key )?credentials|access denied/.test(detail) ||
    ["AUTHENTICATION_ERROR", "UNAUTHORIZED_ERROR", "FORBIDDEN_ERROR"].includes(code)
  )
    classification = "REFUND_AUTHENTICATION_FAILED";
  else if (/insufficient (\w+ )?balance|low (\w+ )?balance|not enough (balance|funds)/.test(detail))
    classification = "REFUND_INSUFFICIENT_BALANCE";
  else if (/already (been )?refunded|fully refunded|refund status is full/.test(detail))
    classification = "REFUND_ALREADY_REFUNDED";
  else if (/not (been )?captured|not in captured|only captured|payment is authorized/.test(detail))
    classification = "REFUND_PAYMENT_NOT_CAPTURED";
  else if (
    field === "amount" ||
    /invalid (refund )?amount|amount (must|should|exceeds|is invalid)|refundable amount/.test(
      detail
    )
  )
    classification = "REFUND_INVALID_AMOUNT";
  else if (
    statusCode === 404 ||
    ["payment_id", "id"].includes(field) ||
    /invalid (payment |id|identifier)|payment (id )?(does not exist|not found|is invalid)|id provided does not exist/.test(
      detail
    )
  )
    classification = "REFUND_INVALID_PAYMENT";
  else if (statusCode === 409) classification = "REFUND_REQUEST_IN_PROGRESS";
  else if (statusCode < 400) classification = "REFUND_OUTCOME_UNKNOWN";
  else classification = "REFUND_PROVIDER_REJECTED";

  return refundError(classification, {
    providerCode: providerCodes.has(code) ? code : undefined,
    providerReason: providerReasons.has(reason) ? reason : undefined,
    providerStatus: statusCode,
    outcomeUnknown:
      write &&
      [
        "REFUND_TIMEOUT",
        "REFUND_NETWORK_ERROR",
        "REFUND_PROVIDER_UNAVAILABLE",
        "REFUND_OUTCOME_UNKNOWN",
        "REFUND_REQUEST_IN_PROGRESS",
        "REFUND_ALREADY_REFUNDED",
      ].includes(classification),
  });
}
