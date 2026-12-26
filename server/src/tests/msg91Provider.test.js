import { expect, it, jest } from "@jest/globals";
import { loadConfig } from "../config/config.js";
import { loadSmsConfig } from "../services/sms/sms.config.js";
import { createMsg91SmsProvider } from "../services/sms/providers/msg91.provider.js";

const env = {
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: "fixture-auth-key",
  MSG91_OTP_TEMPLATE_ID: "fixture-template",
};
const config = loadSmsConfig(env, "test");
const delivery = {
  to: "+919876500003",
  template: "phone-verification",
  variables: { code: "001234" },
};
const requestId = "34676b6d426b303131363537";
const success = () => Response.json({ type: "success", request_id: requestId });

it("validates MSG91 configuration at process startup while mock needs no MSG91 credentials", () => {
  expect(loadSmsConfig({ SMS_PROVIDER: "mock" }, "development").provider).toBe("mock");
  const production = {
    ...process.env,
    ...env,
    NODE_ENV: "production",
    BETTER_AUTH_URL: "https://api.example.com",
    FRONTEND_URL: "https://store.example.com",
    TRUSTED_ORIGINS: "https://store.example.com",
    JWT_SECRET: "fixture-production-jwt-key-for-the-test",
    BETTER_AUTH_SECRET: "fixture-production-auth-key-for-the-test",
  };
  expect(loadConfig(production).sms.timeoutMs).toBe(10000);
  expect(() => loadConfig({ ...production, MSG91_AUTH_KEY: "" })).toThrow(/MSG91_AUTH_KEY/);
  expect(() =>
    loadConfig({
      ...production,
      MSG91_OTP_TEMPLATE_ID: "",
      MSG91_SMS_TEMPLATE_ID: "old-flow-template",
    })
  ).toThrow(/MSG91_OTP_TEMPLATE_ID/);
  expect(loadConfig({ ...production, SMS_PROVIDER: "mock", SMS_MOCK_LOG_OTP: "true" }).sms).toEqual(
    {
      provider: "mock",
      logMockOtp: false,
    }
  );
  expect(() => loadConfig({ ...production, MSG91_AUTH_KEY: "x\r\ny" })).toThrow(/MSG91_AUTH_KEY/);
  for (const timeout of ["500", "30001", "1e4", "invalid"]) {
    expect(() => loadSmsConfig({ ...env, MSG91_TIMEOUT_MS: timeout }, "test")).toThrow(
      /MSG91_TIMEOUT_MS/
    );
  }
});

it("sends the documented SendOTP request with a leading-zero code and returns acceptance", async () => {
  const network = jest.fn(async () => success());
  const provider = createMsg91SmsProvider(config, network);
  await expect(provider.send(delivery)).resolves.toEqual({ status: "accepted", requestId });
  expect(network).toHaveBeenCalledTimes(1);
  const [url, options] = network.mock.calls[0];
  expect(`${url.origin}${url.pathname}`).toBe("https://control.msg91.com/api/v5/otp");
  expect(options).toMatchObject({
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: {
      authkey: env.MSG91_AUTH_KEY,
      accept: "application/json",
      "content-type": "application/json",
    },
    signal: expect.any(AbortSignal),
  });
  expect(options.body).toBe("{}");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    template_id: env.MSG91_OTP_TEMPLATE_ID,
    mobile: "919876500003",
    otp: "001234",
    otp_length: "6",
    otp_expiry: "5",
    realTimeResponse: "1",
  });
});

it.each([
  [207, "credentials", "Invalid authentication key"],
  [400, "template", "Invalid template ID"],
  [203, "sender", "Invalid sender ID or DLT Entity Id Missing"],
  [301, "balance", "Insufficient balance"],
  [202, "recipient", "Invalid mobile number"],
  [418, "allowlist", "IP not whitelisted"],
  [311, "duplicate", "Same SMS content sent within 10 seconds"],
])(
  "handles MSG91 failure code %s in HTTP 200 without retrying",
  async (code, category, message) => {
    const network = jest.fn(async () =>
      Response.json({ type: "error", code: String(code), message })
    );
    await expect(createMsg91SmsProvider(config, network).send(delivery)).rejects.toMatchObject({
      name: "SmsDeliveryError",
      category,
      providerCode: code,
      httpStatus: 200,
    });
    expect(network).toHaveBeenCalledTimes(1);
  }
);

it.each([
  [400, "rejected"],
  [401, "credentials"],
  [403, "credentials"],
  [429, "rate_limit"],
  [500, "provider_unavailable"],
  [503, "provider_unavailable"],
])("maps HTTP %s into %s", async (status, category) => {
  const network = jest.fn(async () => new Response("Provider diagnostic", { status }));
  await expect(createMsg91SmsProvider(config, network).send(delivery)).rejects.toMatchObject({
    category,
    httpStatus: status,
  });
  expect(network).toHaveBeenCalledTimes(1);
});

it.each([
  () => new Response("broken JSON"),
  () => Response.json(["success", requestId]),
  () => Response.json({ type: "success" }),
  () => Response.json({ type: "success", message: requestId }),
  () => Response.json({ type: "success", request_id: "sent" }),
])("rejects malformed or undocumented acceptance responses", async (response) => {
  const network = jest.fn(async () => response());
  await expect(createMsg91SmsProvider(config, network).send(delivery)).rejects.toMatchObject({
    category: "invalid_response",
  });
  expect(network).toHaveBeenCalledTimes(1);
});

it("does not disclose the upstream payload, credentials or raw network errors", async () => {
  const sensitive = [
    delivery.to.slice(1),
    delivery.variables.code,
    env.MSG91_AUTH_KEY,
    env.MSG91_OTP_TEMPLATE_ID,
    "https://control.msg91.com/api/v5/otp?",
  ];
  const network = jest
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        type: "error",
        code: delivery.variables.code,
        message: sensitive.join(" "),
      })
    )
    .mockImplementationOnce(async (url) => {
      throw new Error(`Request failed for ${url} with ${env.MSG91_AUTH_KEY}`);
    });
  const provider = createMsg91SmsProvider(config, network);
  for (const category of ["rejected", "network"]) {
    const failure = await provider.send(delivery).catch((error) => error);
    expect(failure.category).toBe(category);
    expect(failure.cause).toBeUndefined();
    for (const secret of sensitive) {
      expect(`${failure.message} ${JSON.stringify(failure)}`).not.toContain(secret);
    }
  }
  expect(network).toHaveBeenCalledTimes(2);
});

it("cancels a timed-out send without sending another request", async () => {
  const network = jest.fn(
    (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })
  );
  await expect(
    createMsg91SmsProvider({ ...config, timeoutMs: 10 }, network).send(delivery)
  ).rejects.toMatchObject({
    category: "timeout",
  });
  expect(network.mock.calls[0][1].signal.aborted).toBe(true);
  expect(network).toHaveBeenCalledTimes(1);
});

it("validates destination, code and template before opening the HTTP connection", async () => {
  const network = jest.fn();
  const provider = createMsg91SmsProvider(config, network);
  await expect(provider.send({ ...delivery, to: "9876500003" })).rejects.toMatchObject({
    category: "recipient",
  });
  await expect(provider.send({ ...delivery, variables: { code: 1234 } })).rejects.toMatchObject({
    category: "message",
  });
  await expect(provider.send({ ...delivery, template: "unconfigured" })).rejects.toMatchObject({
    category: "template",
  });
  expect(network).not.toHaveBeenCalled();
});
