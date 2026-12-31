import { describe, expect, it } from "@jest/globals";
import { loadConfig } from "../config/config.js";
import { environment } from "../config/env.js";
import { createLogger, sanitize } from "../config/logger.js";

const base = {
  MONGO_URI: "mongodb://localhost:27017/fixture",
  FRONTEND_URL: "http://localhost:3000",
  BETTER_AUTH_URL: "http://localhost:5000",
  JWT_SECRET: "local-jwt-fixture",
  BETTER_AUTH_SECRET: "local-auth-fixture",
  IMAGEKIT_PUBLIC_KEY: "fixture",
  IMAGEKIT_PRIVATE_KEY: "fixture",
  IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/fixture",
};
const deployed = {
  ...base,
  NODE_ENV: "production",
  FRONTEND_URL: "https://fibio.in",
  BETTER_AUTH_URL: "https://api.fibio.in",
  JWT_SECRET: "fixture-deployed-jwt-independent-key-long",
  BETTER_AUTH_SECRET: "fixture-deployed-auth-independent-key-long",
  MSG91_AUTH_KEY: "fixture-sms-key",
  MSG91_OTP_TEMPLATE_ID: "fixture-template",
};

describe("application environment selection", () => {
  it("defaults only an explicitly local process to development", () => {
    const config = loadConfig(base);
    expect(config.appEnv).toBe("development");
    expect(config.nodeEnv).toBe("development");
    expect(config.sms.provider).toBe("mock");
    expect(config.razorpay.mode).toBe("mock");
    expect(config.shipping.mode).toBe("mock");
    expect(config.betterAuth.cookieAttributes).toMatchObject({
      secure: false,
      sameSite: "lax",
      httpOnly: true,
    });
  });
  it.each(["testing", "production"])("uses secure deployment behaviour for %s", (appEnv) => {
    const config = loadConfig({ ...deployed, APP_ENV: appEnv });
    expect(config.isProduction).toBe(true);
    expect(config.isTest).toBe(false);
    expect(config.sms.provider).toBe("msg91");
    expect(config.betterAuth.cookieAttributes.secure).toBe(true);
    expect(config.cookieOptions.sameSite).toBe(config.betterAuth.cookieAttributes.sameSite);
    expect(config.shipping.mode).toBe("mock");
    expect(config.razorpay.mode).toBe(appEnv === "testing" ? "test" : "mock");
  });
  it("requires APP_ENV on Railway and production Node processes", () => {
    expect(() => environment({ RAILWAY_PROJECT_ID: "fixture" })).toThrow(/APP_ENV/);
    expect(() => environment({ NODE_ENV: "production" })).toThrow(/APP_ENV/);
    expect(() => environment({ APP_ENV: "development", RAILWAY_PROJECT_ID: "fixture" })).toThrow(
      /Railway/
    );
  });
  it.each(["test", "staging", "", "invalid"])("rejects invalid APP_ENV=%s", (value) => {
    if (value) expect(() => loadConfig({ ...base, APP_ENV: value })).toThrow(/APP_ENV/);
    else expect(() => loadConfig({ ...deployed, APP_ENV: value })).toThrow(/APP_ENV/);
  });
  it("rejects inconsistent NODE_ENV without overwriting library conventions", () => {
    expect(() => loadConfig({ ...deployed, APP_ENV: "testing", NODE_ENV: "development" })).toThrow(
      /disagree/
    );
    expect(() => loadConfig({ ...base, APP_ENV: "development", NODE_ENV: "testing" })).toThrow(
      /NODE_ENV/
    );
  });
  it("requires credentials, valid integers and strict booleans", () => {
    for (const name of ["MONGO_URI", "JWT_SECRET", "BETTER_AUTH_SECRET", "IMAGEKIT_PRIVATE_KEY"])
      expect(() => loadConfig({ ...base, [name]: "" })).toThrow(name);
    expect(() => loadConfig({ ...base, SHIPPING_FEE_PAISE: "oops" })).toThrow(/SHIPPING_FEE_PAISE/);
    expect(() => loadConfig({ ...base, DISABLE_SCHEDULER: "yes" })).toThrow(/DISABLE_SCHEDULER/);
    expect(() => loadConfig({ ...deployed, APP_ENV: "testing", MSG91_AUTH_KEY: "" })).toThrow(
      /MSG91_AUTH_KEY/
    );
  });
  it("never turns inherited financial credentials into activation", () => {
    const config = loadConfig({
      ...deployed,
      APP_ENV: "production",
      RAZORPAY_KEY_ID: "rzp_live_fixture",
      RAZORPAY_KEY_SECRET: "fixture",
      ITHINK_ACCESS_TOKEN: "fixture",
      ITHINK_SECRET_KEY: "fixture",
    });
    expect(config.razorpay.mode).toBe("mock");
    expect(config.shipping.mode).toBe("mock");
  });
  it("validates explicit live activation and disallows it in testing", () => {
    expect(() => loadConfig({ ...deployed, APP_ENV: "testing", RAZORPAY_MODE: "live" })).toThrow(
      /Live Razorpay/
    );
    expect(() => loadConfig({ ...deployed, APP_ENV: "production", RAZORPAY_MODE: "live" })).toThrow(
      /Live Razorpay/
    );
    expect(() =>
      loadConfig({ ...deployed, APP_ENV: "production", SHIPPING_MODE: "production" })
    ).toThrow(/ITHINK/);
    expect(() =>
      loadConfig({ ...deployed, APP_ENV: "testing", SHIPPING_MODE: "production" })
    ).toThrow(/shipping/);
  });
  it("rejects mock SMS and development controls on deployments", () => {
    for (const APP_ENV of ["testing", "production"]) {
      expect(() => loadConfig({ ...deployed, APP_ENV, SMS_PROVIDER: "mock" })).toThrow(/forbidden/);
      for (const name of [
        "LOG_DEVELOPMENT_OTP",
        "SMS_MOCK_LOG_OTP",
        "ENABLE_PUSH_STUB",
        "ALLOW_MASTER_OTP",
      ])
        expect(() => loadConfig({ ...deployed, APP_ENV, [name]: "true" })).toThrow();
    }
    expect(() =>
      loadConfig({ ...base, FRONTEND_URL: "https://store.example.com", SMS_MOCK_LOG_OTP: "true" })
    ).toThrow(/local/);
    expect(() =>
      loadConfig({ ...base, SMS_PROVIDER: "msg91", SMS_MOCK_LOG_OTP: "true" })
    ).toThrow();
  });
  it("distinguishes a deployed testing app from a test runner", () => {
    expect(environment({ APP_ENV: "testing", NODE_ENV: "production" }).runner).toBe(false);
    expect(environment({ APP_ENV: "testing", NODE_ENV: "test" }).runner).toBe(true);
    expect(environment({ NODE_ENV: "production", JEST_WORKER_ID: "1" }).runner).toBe(true);
    expect(() =>
      environment({ APP_ENV: "testing", NODE_ENV: "test", RAILWAY_PROJECT_ID: "fixture" })
    ).toThrow(/test-runner flags/);
  });
  it("holds a stable startup snapshot outside test fixtures", () => {
    const env = { ...base };
    const config = loadConfig(env);
    env.FRONTEND_URL = "https://unexpected.example.com";
    expect(config.allowedOrigins).toEqual([base.FRONTEND_URL]);
  });
  it("requires HTTPS for cross-site cookies and public deployment origins", () => {
    expect(() => loadConfig({ ...base, COOKIE_SAME_SITE: "none" })).toThrow(/HTTPS/);
    expect(() => loadConfig({ ...deployed, APP_ENV: "testing", TRUSTED_ORIGINS: "*" })).toThrow(
      /origin/
    );
    expect(() =>
      loadConfig({ ...deployed, APP_ENV: "testing", FRONTEND_URL: "http://localhost:3000" })
    ).toThrow(/HTTPS/);
  });
});

it("redacts sensitive fields, nested errors, formatted phones, emails and URL query secrets", () => {
  const output = JSON.stringify(
    sanitize({
      authorization: "Bearer fixture",
      body: { anything: "private" },
      token: "session-value",
      phone: "+919876543210",
      error: new Error(
        "+91 98765 43210 654321 https://provider.example?otp=654321 user@example.com"
      ),
    })
  );
  for (const value of [
    "Bearer fixture",
    "private",
    "session-value",
    "98765",
    "654321",
    "provider.example",
    "user@example.com",
  ])
    expect(output).not.toContain(value);
});

it("keeps operational logs while suppressing production debug and tolerates sink failures", () => {
  const lines = [];
  const logger = createLogger({
    level: () => "info",
    write: (line) => lines.push(JSON.parse(line)),
  });
  logger.debug("auth.session_created");
  logger.info("application.startup");
  logger.warn("auth.verification_failed");
  logger.error("external.failed", { secret: "private" });
  expect(lines.map(({ event }) => event)).toEqual([
    "application.startup",
    "auth.verification_failed",
    "external.failed",
  ]);
  expect(lines[2].secret).toBe("[REDACTED]");
  expect(() =>
    createLogger({
      write: () => {
        throw new Error("sink unavailable");
      },
    }).error("test")
  ).not.toThrow();
});

it("shares canonical and alternate origins without a second setting", () => {
  const config = loadConfig({
    ...deployed,
    APP_ENV: "testing",
    FRONTEND_URL: "https://www.fibio.in, https://fibio.in/,https://www.fibio.in",
  });
  expect(config.frontendUrl).toBe("https://www.fibio.in");
  expect(config.allowedOrigins).toEqual(["https://www.fibio.in", "https://fibio.in"]);
  expect(config.betterAuth.trustedOrigins).toEqual(config.allowedOrigins);
  expect(() => loadConfig({ ...base, FRONTEND_URL: ", ," })).toThrow("FRONTEND_URL");
});
it("formats local request lines with duration and correlation and sanitizes event details", () => {
  const lines = [];
  const local = createLogger({
    level: () => "debug",
    pretty: true,
    color: false,
    write: (s) => lines.push(s),
  });
  local.debug("http.completed", {
    method: "GET",
    route: "/api/products",
    status: 200,
    durationMs: 12,
    requestId: "fixture-request",
  });
  expect(lines[0]).toMatch(
    /^\d{2}:\d{2}:\d{2} GET \/api\/products 200 12ms http.completed fixture-request$/
  );
  local.warn("image.upload_failed", { address: "private fixture", payload: "private fixture" });
  expect(lines[1]).not.toContain("private fixture");
});
