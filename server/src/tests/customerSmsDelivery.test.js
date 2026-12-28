import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest } from "@jest/globals";
import { createCustomerAuth } from "../config/customerAuth.js";
import { clearTestDB, closeTestDB, connectTestDB, getTestPhoneOtp } from "./setup.js";

const authOrigin = "https://api.example.com";
const shopOrigin = "https://shop.example.com";
const phoneNumber = "+919876500001";
const msg91Env = {
  SMS_PROVIDER: "msg91",
  SMS_MOCK_LOG_OTP: "false",
  MSG91_AUTH_KEY: "fixture-auth-key",
  MSG91_OTP_TEMPLATE_ID: "fixture-template",
  BETTER_AUTH_URL: authOrigin,
  FRONTEND_URL: shopOrigin,
  TRUSTED_ORIGINS: shopOrigin,
  LOG_DEVELOPMENT_OTP: "false",
  NODE_ENV: "production",
};
const originalEnv = Object.fromEntries(Object.keys(msg91Env).map((key) => [key, process.env[key]]));

function postAuth(auth, path, body) {
  return auth.handler(
    new Request(`${authOrigin}/api/v1/customers/auth/${path}`, {
      method: "POST",
      headers: { Origin: shopOrigin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

beforeAll(connectTestDB);
beforeEach(() => {
  Object.assign(process.env, msg91Env);
});
afterEach(async () => {
  Object.assign(process.env, originalEnv);
  jest.restoreAllMocks();
  await clearTestDB();
});
afterAll(closeTestDB);

it.each([
  ["development", "Lax"],
  ["production", "Lax"],
])(
  "uses MSG91 for phone sign-in in %s and keeps existing cookie flags",
  async (nodeEnv, sameSite) => {
    process.env.NODE_ENV = nodeEnv;
    if (nodeEnv === "development") {
      process.env.LOG_DEVELOPMENT_OTP = "true";
    }
    const network = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ type: "success", request_id: "34676b6d426b303131363537" })
      );
    const log = jest.spyOn(console, "info").mockImplementation(() => {});
    const auth = await createCustomerAuth({ smsFetch: network });

    const sent = await postAuth(auth, "phone-number/send-otp", { phoneNumber });
    expect(sent.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(1);
    const [url] = network.mock.calls[0];
    expect(url.origin).toBe("https://control.msg91.com");
    expect(url.searchParams.get("mobile")).toBe(phoneNumber.slice(1));
    const code = url.searchParams.get("otp");
    expect(code).toMatch(/^\d{6}$/);
    expect(await getTestPhoneOtp(phoneNumber)).toBe(code);
    const output = JSON.stringify(log.mock.calls);
    expect(output).not.toContain(code);
    expect(output).not.toContain(phoneNumber);
    expect(output).not.toContain(msg91Env.MSG91_AUTH_KEY);

    const verified = await postAuth(auth, "phone-number/verify", { phoneNumber, code });
    expect(verified.status).toBe(200);
    const sessionCookie = verified.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("__Secure-better-auth.session_token="));
    expect(sessionCookie).toContain(`SameSite=${sameSite}`);
    expect(sessionCookie).toMatch(/(?:^|; )Secure(?:;|$)/);
    expect(sessionCookie).toMatch(/(?:^|; )HttpOnly(?:;|$)/);
    expect(network).toHaveBeenCalledTimes(1);
  }
);

it("reports an MSG91 failure without logging request data or leaving an undelivered code", async () => {
  const network = jest.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    throw new Error(`Request failed for ${url} with ${options.headers.authkey}`);
  });
  const log = jest.spyOn(console, "info").mockImplementation(() => {});
  const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
  const auth = await createCustomerAuth({ smsFetch: network });

  const response = await postAuth(auth, "phone-number/send-otp", { phoneNumber });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "SMS_UNAVAILABLE" });
  expect(network).toHaveBeenCalledTimes(1);
  expect(await getTestPhoneOtp(phoneNumber)).toBeUndefined();
  expect(log).not.toHaveBeenCalled();
  expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('"event":"sms.provider_rejected"'));
  expect(JSON.stringify(errorLog.mock.calls)).not.toContain(msg91Env.MSG91_AUTH_KEY);
});

it("refuses production mock SMS and keeps email sign-in disabled", async () => {
  process.env.SMS_PROVIDER = "mock";
  const network = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
  await expect(createCustomerAuth()).rejects.toThrow(/mock is forbidden in production/);

  process.env.SMS_PROVIDER = "msg91";
  const auth = await createCustomerAuth({ smsFetch: network });

  const email = await postAuth(auth, "email-otp/send-verification-otp", {
    email: "customer@example.com",
    type: "sign-in",
  });
  expect(email.status).toBe(404);
  expect(await getTestPhoneOtp(phoneNumber)).toBeUndefined();
  expect(network).not.toHaveBeenCalled();
});
