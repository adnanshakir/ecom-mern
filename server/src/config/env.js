import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import development from "./development.js";
import testing from "./testing.js";
import production from "./production.js";

export const profiles = { development, testing, production };
export const runtimeEnv = process.env;

// Do not load local secrets in a deployment or a test runner.
if (
  !runtimeEnv.RAILWAY_ENVIRONMENT_ID &&
  !runtimeEnv.RAILWAY_PROJECT_ID &&
  !["test", "production"].includes(runtimeEnv.NODE_ENV) &&
  !["testing", "production"].includes(runtimeEnv.APP_ENV)
) {
  dotenv.config({ path: fileURLToPath(new URL("../../.env", import.meta.url)), quiet: true });
}

export function environment(env) {
  const runner =
    env.NODE_ENV === "test" || Boolean(env.JEST_WORKER_ID) || Boolean(env.NODE_TEST_CONTEXT);
  const deployed = Boolean(env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID);
  if (deployed && runner) {
    throw new Error("Automated test-runner flags cannot be used in a Railway deployment");
  }
  if (!env.APP_ENV && !runner && (deployed || env.NODE_ENV === "production")) {
    throw new Error("APP_ENV is required on deployed environments");
  }
  const selected = env.APP_ENV || (env.NODE_ENV === "production" ? "production" : "development");
  if (!z.enum(["development", "testing", "production"]).safeParse(selected).success) {
    throw new Error("Invalid APP_ENV: expected development, testing or production");
  }
  const nodeEnv = env.NODE_ENV || (selected === "development" ? "development" : "production");
  if (!z.enum(["development", "test", "production"]).safeParse(nodeEnv).success)
    throw new Error("Invalid NODE_ENV");
  if (
    !runner &&
    (nodeEnv !== (selected === "development" ? "development" : "production") ||
      (deployed && selected === "development"))
  ) {
    throw new Error("APP_ENV and NODE_ENV disagree, or development was selected on Railway");
  }
  return { appEnv: selected, nodeEnv, runner, profile: profiles[selected] };
}

export function booleanSetting(env, key, fallback = false) {
  const raw = String(env[key] ?? "").trim();
  if (!raw) return fallback;
  if (!z.enum(["true", "false"]).safeParse(raw).success)
    throw new Error(`${key} must be true or false`);
  return raw === "true";
}

export function integerSetting(env, key, fallback, min, max) {
  const raw = String(env[key] ?? "").trim() || String(fallback);
  const parsed = z.number().int().min(min).max(max).safeParse(Number(raw));
  if (!/^\d+$/.test(raw) || !parsed.success)
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  return parsed.data;
}

// Establish standard library mode before dependent SDK modules initialize.
const runtimeSelection = environment(runtimeEnv);
if (!runtimeEnv.NODE_ENV) runtimeEnv.NODE_ENV = runtimeSelection.nodeEnv;
