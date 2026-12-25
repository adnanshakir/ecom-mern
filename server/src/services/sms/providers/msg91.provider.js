import { isCanonicalIndianPhoneNumber } from "../../../utils/phoneUtils.js";
import { SmsDeliveryError } from "../sms.errors.js";

const sendUrl = "https://control.msg91.com/api/v5/flow";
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
  const templates = { "phone-verification": config.smsTemplateId };
  return {
    async send({ to, template, variables }) {
      if (!Object.hasOwn(templates, template)) throw new SmsDeliveryError("template");
      if (!isCanonicalIndianPhoneNumber(to)) throw new SmsDeliveryError("recipient");

      const { code } = variables ?? {};
      if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new SmsDeliveryError("message");
      const signal = AbortSignal.timeout(config.timeoutMs);
      let response;
      let body;
      try {
        response = await fetchImpl(sendUrl, {
          method: "POST",
          headers: {
            accept: "application/json",
            authkey: config.authKey,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            template_id: templates[template],
            recipients: [{ mobiles: to.slice(1), OTP: code }],
          }),
          redirect: "error",
          signal,
        });
        body = await response.json();
      } catch {
        if (signal.aborted) throw new SmsDeliveryError("timeout");
        if (!response) throw new SmsDeliveryError("network");
        throw responseError(response.status);
      }

      const requestId = body?.message;
      if (
        !response.ok ||
        body?.type !== "success" ||
        typeof requestId !== "string" ||
        !/^[a-zA-Z0-9]{24}$/.test(requestId)
      ) {
        throw responseError(response.status, body);
      }
      return { status: "accepted", requestId };
    },
  };
}
