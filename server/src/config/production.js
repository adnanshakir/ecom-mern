import testing from "./testing.js";

export default Object.freeze({
  ...testing,
  logLevel: "info",
  // Switching APP_ENV must never activate a financial provider.
  paymentMode: "mock",
  shippingMode: "mock",
});
