export const manualAdmin = process.env.FIBIO_MANUAL_ADMIN === "1";
export const storefront = manualAdmin ? "http://127.0.0.1:3140" : "http://127.0.0.1:3139";
export const backend = manualAdmin ? "http://127.0.0.1:5140" : "http://127.0.0.1:5139";

export function assertSafeEnvironment(env = process.env) {
  for (const key of [
    "RAILWAY_PROJECT_ID",
    "RAILWAY_ENVIRONMENT_ID",
    "MONGO_URI",
    "MONGODB_URI",
    "ITHINK_ACCESS_TOKEN",
    "ITHINK_SECRET_KEY",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "MSG91_AUTH_KEY",
    "FIREBASE_SERVICE_ACCOUNT_B64",
  ]) {
    if (env[key]) throw new Error(`Unset ${key} before running shipping tests`);
  }
  const allowed = {
    APP_ENV: ["development"],
    NODE_ENV: ["development", "test"],
    SHIPPING_MODE: ["mock"],
    RAZORPAY_MODE: ["mock"],
    SMS_PROVIDER: ["mock"],
  };
  for (const [key, values] of Object.entries(allowed)) {
    if (env[key] && !values.includes(env[key])) {
      throw new Error(`Unsafe ${key} for shipping tests`);
    }
  }
}
