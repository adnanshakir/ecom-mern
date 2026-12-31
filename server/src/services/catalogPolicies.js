import { config } from "../config/config.js";
import ApiError from "../utils/apiError.js";

export function paymentEligibility(products, destination) {
  const restrictions = { prepaid: [], cod: [] };
  for (const product of products) {
    const method = { prepaid_only: "cod", cod_only: "prepaid" }[product.paymentPolicy];
    if (method) restrictions[method].push({ id: String(product._id), name: product.name });
  }
  const reasons = {};
  for (const method of ["prepaid", "cod"]) {
    if (restrictions[method].length)
      reasons[method] = {
        code: "PRODUCT_PAYMENT_RESTRICTED",
        products: restrictions[method],
        message: `${restrictions[method].map(({ name }) => name).join(", ")} ${restrictions[method].length === 1 ? "does" : "do"} not support ${method === "cod" ? "cash on delivery" : "prepaid payment"}.`,
      };
    else if (destination && !destination[method])
      reasons[method] = {
        code: "DELIVERY_UNAVAILABLE",
        message: "Delivery is unavailable for the selected payment method",
      };
  }
  const gateway = config.razorpay;
  if (!reasons.prepaid && (gateway.mode === "mock" || !gateway.keyId || !gateway.keySecret)) {
    reasons.prepaid = {
      code: "PAYMENT_UNAVAILABLE",
      message: "Online payment is currently unavailable.",
    };
  }
  return { eligibility: { prepaid: !reasons.prepaid, cod: !reasons.cod }, reasons };
}

export function assertPaymentMethod(result, method) {
  const { prepaid, cod } = result.reasons;
  if (prepaid?.products && cod?.products) {
    const error = new ApiError(
      422,
      `${cod.message} ${prepaid.message} Remove an item to continue checkout.`,
      "PAYMENT_POLICY_CONFLICT"
    );
    error.fields = { prepaid: prepaid.products, cod: cod.products };
    throw error;
  }
  const reason = result.reasons[method];
  if (!reason) return;
  const status = reason.code === "PAYMENT_UNAVAILABLE" ? 503 : 422;
  const error = new ApiError(status, reason.message, reason.code);
  if (reason.products) error.fields = { products: reason.products };
  throw error;
}

export function applyFreeShipping(quote, method) {
  return {
    ...quote,
    options: quote.options.map((option) => {
      const codFee = option.codFeePaise;
      if (
        method === "cod" &&
        (!Number.isSafeInteger(codFee) || codFee < 0 || codFee > option.chargePaise)
      )
        return option;
      return {
        ...option,
        carrierChargePaise: option.chargePaise,
        chargePaise: method === "cod" ? codFee : 0,
      };
    }),
  };
}
