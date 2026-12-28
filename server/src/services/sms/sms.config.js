export function loadSmsConfig(env, nodeEnv) {
  const provider = String(env.SMS_PROVIDER ?? "").trim();
  if (!["mock", "msg91"].includes(provider)) {
    throw new Error("SMS_PROVIDER must be explicitly set to mock or msg91");
  }
  if (["testing", "production"].includes(nodeEnv) && provider === "mock") {
    throw new Error("SMS_PROVIDER=mock is forbidden in production");
  }

  const inspect = String(env.SMS_MOCK_LOG_OTP ?? "false").trim();
  if (!["true", "false"].includes(inspect)) {
    throw new Error("SMS_MOCK_LOG_OTP must be true or false");
  }
  if (inspect === "true" && (nodeEnv !== "development" || provider !== "mock")) {
    throw new Error("SMS_MOCK_LOG_OTP requires the mock provider in development");
  }

  if (provider === "mock") return Object.freeze({ provider, logMockOtp: inspect === "true" });

  const authKey = String(env.MSG91_AUTH_KEY ?? "").trim();
  if (!/^[!-~]+$/.test(authKey)) throw new Error("Set a valid MSG91_AUTH_KEY for MSG91 SMS");

  const otpTemplateId = String(env.MSG91_OTP_TEMPLATE_ID ?? "").trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(otpTemplateId)) {
    throw new Error("Set MSG91_OTP_TEMPLATE_ID to an approved MSG91 SendOTP template ID");
  }

  const timeout = String(env.MSG91_TIMEOUT_MS ?? "10000").trim() || "10000";
  const timeoutMs = Number(timeout);
  if (!/^\d+$/.test(timeout) || timeoutMs < 1000 || timeoutMs > 30000) {
    throw new Error("MSG91_TIMEOUT_MS must be an integer between 1000 and 30000");
  }

  return Object.freeze({ provider, authKey, otpTemplateId, timeoutMs });
}
