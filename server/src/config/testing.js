import development from "./development.js";

// Railway testing is a deployed application, never an automated test runner.
export default Object.freeze({
  ...development,
  logLevel: "debug",
  secureCookies: true,
  cookieSameSite: "lax",
  smsProvider: "msg91",
  paymentMode: "test",
  // Staging still requires explicit SHIPPING_MODE=staging and credentials.
  shippingMode: "mock",
  authSendMax: 10,
  authVerifyMax: 30,
});
