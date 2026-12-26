import { shippingConfig } from "./shipping.js";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { loadSmsConfig } from "../services/sms/sms.config.js";

// Development loads server/.env. Tests inject isolated values and production uses deployment secrets.
if (!["test", "production"].includes(process.env.NODE_ENV)) {
  dotenv.config({ path: fileURLToPath(new URL("../../.env", import.meta.url)), quiet: true });
}

export function loadConfig(env = process.env) {
  const value = (key, fallback = "") => String(env[key] ?? "").trim() || fallback;
  const required = (key) => {
    const result = value(key);
    if (!result) throw new Error(`Missing required environment variable: ${key}`);
    return result;
  };
  const production = () => value("NODE_ENV", "development") === "production";
  const integer = (key, fallback, min, max) => {
    const result = value(key, String(fallback));
    if (!/^\d+$/.test(result) || Number(result) < min || Number(result) > max) {
      throw new Error(`${key} must be an integer between ${min} and ${max}`);
    }
    return Number(result);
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
  const frontendOrigins = () => origins("FRONTEND_URL", frontend());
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
    mongodbUri: required("MONGO_URI"),
    get nodeEnv() {
      return value("NODE_ENV", "development");
    },
    get isProduction() {
      return production();
    },
    get isTest() {
      return this.nodeEnv === "test";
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
    shipping: shippingConfig(env),
    shippingFeePaise: integer("SHIPPING_FEE_PAISE", 10000, 0, 100_000_000),
    lowStockThreshold: integer("LOW_STOCK_THRESHOLD", 10, 0, 1_000_000),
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
          sameSite: production() ? "lax" : "none",
          secure: true,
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
      return loadSmsConfig(env, this.nodeEnv);
    },
    masterOtp: {
      get isAllowed() {
        return !production() && value("ALLOW_MASTER_OTP") === "true";
      },
      get masterCode() {
        return value("MASTER_OTP_CODE");
      },
    },
    get logDevelopmentOtp() {
      return this.nodeEnv === "development" && value("LOG_DEVELOPMENT_OTP") === "true";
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
      mode: value("RAZORPAY_MODE", "test"),
      timeoutMs: integer("RAZORPAY_TIMEOUT_MS", 10000, 100, 120000),
    },

    get cookieOptions() {
      return {
        httpOnly: true,
        secure: production(),
        sameSite: production() ? "none" : "lax",
        path: "/",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      };
    },
  };

  if (!["development", "test", "production"].includes(config.nodeEnv))
    throw new Error("Invalid NODE_ENV");
  if (!frontend()) throw new Error("Missing required environment variable: FRONTEND_URL");
  void config.allowedOrigins;
  void config.betterAuth.url;
  const { keyId, keySecret, webhookSecret, mode } = config.razorpay;
  if (!["test", "live"].includes(mode)) throw new Error("RAZORPAY_MODE must be test or live");
  if (Boolean(keyId) !== Boolean(keySecret) || (keyId && !keyId.startsWith(`rzp_${mode}_`))) {
    throw new Error("Configure matching Razorpay keys for RAZORPAY_MODE");
  }
  if (mode === "live" && (!production() || !keyId || !webhookSecret)) {
    throw new Error("Live Razorpay requires production, live credentials and a webhook secret");
  }

  if (production()) {
    const secrets = [config.jwtSecret.secret, config.betterAuth.secret];
    if (
      new Set(secrets).size !== secrets.length ||
      secrets.some(
        (secret) => secret.length < 32 || /^(change.me|replace|example|test[-_])/i.test(secret)
      )
    ) {
      throw new Error(
        "JWT_SECRET and BETTER_AUTH_SECRET must be distinct production secrets of at least 32 characters"
      );
    }
    if (value("ALLOW_MASTER_OTP") === "true" || value("LOG_DEVELOPMENT_OTP") === "true") {
      throw new Error("Development OTP options must be disabled in production");
    }
  }

  void config.sms;
  return Object.freeze(config);
}

export const config = loadConfig();
