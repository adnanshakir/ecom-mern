import { isCanonicalIndianPhoneNumber } from "../../../utils/phoneUtils.js";
import { SmsDeliveryError } from "../sms.errors.js";

const sendOtpUrl = "https://control.msg91.com/api/v5/otp";
const providerErrors = new Map([
  [101, "recipient"],
  [201, "credentials"],
  [202, "recipient"],
  [203, "sender"],
  [204, "credentials"],
  [207, "credentials"],
  [208, "allowlist"],
  [211, "template"],
  [301, "balance"],
  [311, "duplicate"],
  [400, "template"],
  [401, "template"],
  [403, "template"],
  [418, "allowlist"],
  [603, "sender"],
  [604, "recipient"],
]);

function responseError(status, body) {
  const code =
    typeof body?.code === "string" || typeof body?.code === "number"
      ? Number(body.code)
      : undefined;
  const httpStatus = status;
  if (status === 429) return new SmsDeliveryError("rate_limit", { httpStatus });
  if (status >= 500) return new SmsDeliveryError("provider_unavailable", { httpStatus });
  if (providerErrors.has(code)) {
    return new SmsDeliveryError(providerErrors.get(code), { httpStatus, providerCode: code });
  }
  if (status === 401 || status === 403) return new SmsDeliveryError("credentials", { httpStatus });
  if (status >= 400 || body?.type === "error")
    return new SmsDeliveryError("rejected", { httpStatus });
  return new SmsDeliveryError("invalid_response", { httpStatus });
}

export function createMsg91SmsProvider(config, fetchImpl = globalThis.fetch) {
  return {
    async send({ to, template, variables }) {
      if (template !== "phone-verification") throw new SmsDeliveryError("template");
      if (!isCanonicalIndianPhoneNumber(to)) throw new SmsDeliveryError("recipient");

      const { code } = variables ?? {};
      if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new SmsDeliveryError("message");
      // The provider requires the code in the query. Keep the full URL out of diagnostics.
      const url = new URL(sendOtpUrl);
      url.search = new URLSearchParams({
        template_id: config.otpTemplateId,
        mobile: to.slice(1),
        otp: code,
        otp_length: "6",
        otp_expiry: "5",
        realTimeResponse: "1",
      }).toString();
      const signal = AbortSignal.timeout(config.timeoutMs);
      let response;
      let body;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            accept: "application/json",
            authkey: config.authKey,
            "content-type": "application/json",
          },
          body: "{}",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        body = await response.json();
      } catch {
        if (signal.aborted) throw new SmsDeliveryError("timeout");
        if (!response) throw new SmsDeliveryError("network");
        throw responseError(response.status);
      }

      const requestId = body?.request_id;
      if (
        !response.ok ||
        body?.type !== "success" ||
        typeof requestId !== "string" ||
        !/^[a-zA-Z0-9]{24}$/.test(requestId)
      ) {
        throw responseError(response.status, body);
      }
      return { status: "accepted", requestId, httpStatus: response.status };
    },
  };
}
