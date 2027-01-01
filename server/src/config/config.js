import { shippingConfig } from "./shipping.js";
import { runtimeEnv, environment, booleanSetting, integerSetting, profiles } from "./env.js";
import { loadSmsConfig } from "../services/sms/sms.config.js";

export function loadConfig(env = runtimeEnv) {
  const selected = environment(env);
  // Deployed configuration is a startup snapshot. Test fixtures can still vary injected settings.
  if (!selected.runner) env = { ...env };
  const value = (key, fallback = "") => String(env[key] ?? "").trim() || fallback;
  const required = (key) => {
    const result = value(key);
    if (!result) throw new Error(`Missing required environment variable: ${key}`);
    return result;
  };
  const profile = () => environment(env).profile;
  const production = () => environment(env).appEnv !== "development";
  const integer = (key, fallback, min, max) => integerSetting(env, key, fallback, min, max);
  const flag = (key, fallback = false) => booleanSetting(env, key, fallback);
  const objectId = (key) => {
    const id = value(key);
    return /^[a-f\d]{24}$/i.test(id) ? id.toLowerCase() : null;
  };
  const origin = (key, raw) => {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(`${key} must be a valid HTTP(S) origin`);
    }
    const local = /^(?:.*\.)?localhost$|^127\.|^0\.0\.0\.0$|^\[::1\]$/.test(url.hostname);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.hostname.includes("*") ||
      (production() && (url.protocol !== "https:" || local))
    ) {
      throw new Error(`${key} must be a valid ${production() ? "public HTTPS" : "HTTP(S)"} origin`);
    }
    return url.origin;
  };

  const port = integer("PORT", 5000, 1, 65535);
  const frontend = () => value("FRONTEND_URL", value("FRONTEND", value("frontend")));
  const origins = (key, raw) =>
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => origin(key, entry));
  const frontendOrigins = () => [...new Set(origins("FRONTEND_URL", frontend()))];
  // Legacy deployments can migrate additional origins into FRONTEND_URL, primary first.
  const trustedOrigins = () =>
    origins(
      "TRUSTED_ORIGINS",
      value(
        "TRUSTED_ORIGINS",
        value("TRUSTED", value("trusted", value("TRUSTED_ORIGIN", value("trusted_origin"))))
      )
    );
  const allowedOrigins = () => [...new Set([...frontendOrigins(), ...trustedOrigins()])];

  const config = {
    port,
    get appEnv() {
      return environment(env).appEnv;
    },
    get behaviour() {
      return environment(env).runner ? profiles.testing : profile();
    },
    get logLevel() {
      return value("LOG_LEVEL", profile().logLevel);
    },
    mongodbUri: required("MONGO_URI"),
    get nodeEnv() {
      return environment(env).nodeEnv;
    },
    get isProduction() {
      return production();
    },
    get isTest() {
      return environment(env).runner;
    },
    get frontendUrl() {
      return frontendOrigins()[0];
    },
    get frontendUrls() {
      return frontendOrigins();
    },
    get allowedOrigins() {
      return allowedOrigins();
    },

    // Use a proxy hop count only if the API cannot be reached around that proxy.
    trustedProxyHops: integer("TRUST_PROXY_HOPS", 0, 0, 5),
    shipping: shippingConfig({
      ...env,
      APP_ENV: selected.appEnv,
      SHIPPING_MODE: value("SHIPPING_MODE", selected.profile.shippingMode),
    }),
    get returns() {
      const enabled =
        value("POST_DELIVERY_RETURNS_MOCK", "false") === "true" &&
        selected.appEnv === "development" &&
        this.shipping.mode === "mock";
      const windowDays = Number(value("RETURNS_DEFAULT_WINDOW_DAYS", "0"));
      const supported = ["return", "replacement", "exchange"];
      const types = [
        ...new Set(
          value("RETURNS_DEFAULT_TYPES", "")
            .split(",")
            .map((type) => type.trim())
        ),
      ];
      const defaults =
        enabled &&
        Number.isSafeInteger(windowDays) &&
        windowDays > 0 &&
        windowDays <= 3650 &&
        types.every((type) => supported.includes(type))
          ? { types, windowDays, reasons: [] }
          : null;
      return { enabled, defaults };
    },
    shippingFeePaise: integer(
      "SHIPPING_FEE_PAISE",
      selected.profile.shippingFeePaise,
      0,
      100_000_000
    ),
    lowStockThreshold: integer(
      "LOW_STOCK_THRESHOLD",
      selected.profile.lowStockThreshold,
      0,
      1_000_000
    ),
    csvImageOrigins: origins("CSV_IMAGE_IMPORT_ORIGINS", value("CSV_IMAGE_IMPORT_ORIGINS")),

    betterAuth: {
      get url() {
        const raw = production()
          ? required("BETTER_AUTH_URL")
          : value("BETTER_AUTH_URL", `http://localhost:${port}`);
        return origin("BETTER_AUTH_URL", raw);
      },
      secret: required("BETTER_AUTH_SECRET"),
      get trustedOrigins() {
        return allowedOrigins();
      },
      get cookieAttributes() {
        return {
          sameSite: value("COOKIE_SAME_SITE", profile().cookieSameSite),
          secure: profile().secureCookies || new URL(this.url).protocol === "https:",
          httpOnly: true,
          path: "/",
        };
      },
    },
    jwtSecret: {
      secret: required("JWT_SECRET"),
      accessExpiry: "15m",
      refreshExpiry: "7d",
    },
    get sms() {
      const sms = loadSmsConfig(
        { ...env, SMS_PROVIDER: value("SMS_PROVIDER", profile().smsProvider) },
        this.appEnv
      );
      if (
        sms.logMockOtp &&
        ![this.betterAuth.url, ...this.allowedOrigins].every((url) =>
          /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname)
        )
      ) {
        throw new Error("Mock OTP inspection requires explicitly local development origins");
      }
      return sms;
    },
    get logDevelopmentOtp() {
      return (
        this.appEnv === "development" && this.sms.provider === "mock" && flag("LOG_DEVELOPMENT_OTP")
      );
    },

    get notifications() {
      return {
        serviceAccount: value("FIREBASE_SERVICE_ACCOUNT_B64"),
        pushStub: !production() && flag("ENABLE_PUSH_STUB"),
        allowlist: value("PUSH_ALLOWLIST_CUSTOMER_IDS")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      };
    },
    get schedulerDisabled() {
      return flag("DISABLE_SCHEDULER");
    },
    refundClaimLeaseMs: integer("REFUND_CLAIM_LEASE_MS", 120000, 1000, 3600000),
    bootstrapAdmin: {
      name: value("BOOTSTRAP_ADMIN_NAME", "Super Admin"),
      email: value("BOOTSTRAP_ADMIN_EMAIL").toLowerCase(),
      password: value("BOOTSTRAP_ADMIN_PASSWORD"),
    },
    imagekit: {
      publicKey: required("IMAGEKIT_PUBLIC_KEY"),
      privateKey: required("IMAGEKIT_PRIVATE_KEY"),
      urlEndpoint: required("IMAGEKIT_URL_ENDPOINT"),
    },

    // Test and live modes share the provider API but use separate credentials and webhooks.
    razorpay: {
      get keyId() {
        return value("RAZORPAY_KEY_ID");
      },
      get keySecret() {
        return value("RAZORPAY_KEY_SECRET");
      },
      get webhookSecret() {
        return value("RAZORPAY_WEBHOOK_SECRET");
      },
      mode: value("RAZORPAY_MODE", selected.profile.paymentMode),
      timeoutMs: integer("RAZORPAY_TIMEOUT_MS", 10000, 100, 120000),
    },
    get paymentTest() {
      const userId = objectId("PAYMENT_TEST_USER_ID");
      const productId = objectId("PAYMENT_TEST_PRODUCT_ID");
      return {
        enabled: value("PAYMENT_TEST_ENABLED") === "true" && Boolean(userId && productId),
        userId,
        productId,
      };
    },

    get cookieOptions() {
      return {
        httpOnly: true,
        secure: this.betterAuth.cookieAttributes.secure,
        sameSite: this.betterAuth.cookieAttributes.sameSite,
        path: "/",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      };
    },
  };

  if (!["development", "test", "production"].includes(config.nodeEnv))
    throw new Error("Invalid NODE_ENV");
  if (!frontendOrigins().length)
    throw new Error("Missing required environment variable: FRONTEND_URL");
  void config.allowedOrigins;
  void config.betterAuth.url;
  const { keyId, keySecret, webhookSecret, mode } = config.razorpay;
  if (!["mock", "test", "live"].includes(mode))
    throw new Error("RAZORPAY_MODE must be mock, test or live");
  if (
    Boolean(keyId) !== Boolean(keySecret) ||
    (mode !== "mock" && keyId && !keyId.startsWith(`rzp_${mode}_`))
  ) {
    throw new Error("Configure matching Razorpay keys for RAZORPAY_MODE");
  }
  if (mode === "live" && (config.appEnv !== "production" || !keyId || !webhookSecret)) {
    throw new Error("Live Razorpay requires production, live credentials and a webhook secret");
  }

  if (!["debug", "info", "warn", "error", "silent"].includes(config.logLevel))
    throw new Error("Invalid LOG_LEVEL");
  if (!["lax", "strict", "none"].includes(config.betterAuth.cookieAttributes.sameSite))
    throw new Error("Invalid COOKIE_SAME_SITE");
  if (
    config.betterAuth.cookieAttributes.sameSite === "none" &&
    !config.betterAuth.cookieAttributes.secure
  )
    throw new Error("SameSite=None requires HTTPS");
  flag("DISABLE_SCHEDULER");
  flag("ENABLE_PUSH_STUB");
  flag("LOG_DEVELOPMENT_OTP");
  if (value("ALLOW_MASTER_OTP") === "true") throw new Error("Master OTP bypass is forbidden");
  if (production()) {
    const secrets = [config.jwtSecret.secret, config.betterAuth.secret];
    if (
      new Set(secrets).size !== secrets.length ||
      secrets.some(
        (secret) => secret.length < 32 || /^(change.me|replace|example|test[-_]|<)/i.test(secret)
      )
    ) {
      throw new Error(
        "JWT_SECRET and BETTER_AUTH_SECRET must be distinct production secrets of at least 32 characters"
      );
    }
    if (flag("LOG_DEVELOPMENT_OTP") || flag("SMS_MOCK_LOG_OTP") || flag("ENABLE_PUSH_STUB")) {
      throw new Error("Development options must be disabled in testing and production");
    }
  }

  if (!/^mongodb(?:\+srv)?:\/\/[^\s]+$/.test(config.mongodbUri))
    throw new Error("MONGO_URI must be a MongoDB connection URI");
  void config.sms;
  return Object.freeze(config);
}

export const config = loadConfig();
// Library conventions follow APP_ENV, without ever inventing NODE_ENV=testing.
if (!runtimeEnv.NODE_ENV) runtimeEnv.NODE_ENV = config.nodeEnv;
