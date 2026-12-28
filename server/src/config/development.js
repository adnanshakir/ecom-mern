// Ordinary behaviour belongs here; credentials always come from the environment.
export default Object.freeze({
  logLevel: "debug",
  secureCookies: false,
  cookieSameSite: "lax",
  smsProvider: "mock",
  paymentMode: "mock",
  shippingMode: "mock",
  authSendMax: 20,
  authVerifyMax: 60,
  authWindowSeconds: 900,
  sessionExpiresSeconds: 604800,
  sessionUpdateSeconds: 86400,
  shippingFeePaise: 10000,
  lowStockThreshold: 10,
});
