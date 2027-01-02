import { config } from "../config/config.js";
import ApiError from "../utils/apiError.js";

export function prepaidAvailability(destination) {
  let prepaid;
  if (destination && !destination.prepaid) {
    prepaid = { code: "DELIVERY_UNAVAILABLE", message: "Delivery is unavailable at this pincode." };
  } else {
    const { mode, keyId, keySecret } = config.razorpay;
    if (mode === "mock" || !keyId || !keySecret)
      prepaid = {
        code: "PAYMENT_UNAVAILABLE",
        message: "Online payment is currently unavailable.",
      };
  }
  return { eligibility: { prepaid: !prepaid }, reasons: prepaid ? { prepaid } : {} };
}

export function assertCheckoutAvailable({ prepaid }) {
  if (prepaid)
    throw new ApiError(
      prepaid.code === "PAYMENT_UNAVAILABLE" ? 503 : 422,
      prepaid.message,
      prepaid.code
    );
}
