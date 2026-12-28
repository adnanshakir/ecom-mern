import { booleanSetting } from "./env.js";
const bases = {
  staging: "https://pre-alpha.ithinklogistics.com/api_v3",
  production: "https://my.ithinklogistics.com/api_v3",
};

export function shippingConfig(env) {
  const mode = env.SHIPPING_MODE?.trim() || "mock";
  if (!["mock", "staging", "production"].includes(mode)) throw new Error("Invalid SHIPPING_MODE");
  if (
    mode === "production" &&
    (env.NODE_ENV !== "production" || (env.APP_ENV && env.APP_ENV !== "production"))
  )
    throw new Error("Production shipping requires NODE_ENV=production");
  const settings = { mode, provider: mode === "mock" ? "mock" : "ithink" };
  for (const [name, key] of Object.entries({
    accessToken: "ACCESS_TOKEN",
    secretKey: "SECRET_KEY",
    pickupId: "PICKUP_ADDRESS_ID",
    returnId: "RETURN_ADDRESS_ID",
  })) {
    settings[name] = env["ITHINK_" + key]?.trim();
    if (mode !== "mock" && !settings[name]) throw new Error("Missing ITHINK_" + key);
  }
  if (mode !== "mock") {
    settings.base =
      env["ITHINK_" + mode.toUpperCase() + "_BASE_URL"]?.trim().replace(/\/$/, "") || bases[mode];
    if (settings.base !== bases[mode])
      throw new Error("Unexpected iThink base URL for selected environment");
    if (![settings.pickupId, settings.returnId].every((id) => /^[1-9]\d*$/.test(id)))
      throw new Error("Invalid iThink warehouse IDs");
  }
  settings.timeoutMs = Number(env.ITHINK_TIMEOUT_MS || 10000);
  settings.paddingCm = Number(env.SHIPPING_BOX_PADDING_CM || 0);
  if (
    !Number.isInteger(settings.timeoutMs) ||
    settings.timeoutMs < 100 ||
    settings.timeoutMs > 120000
  )
    throw new Error("Invalid ITHINK_TIMEOUT_MS");
  if (!Number.isFinite(settings.paddingCm) || settings.paddingCm < 0 || settings.paddingCm > 100)
    throw new Error("Invalid SHIPPING_BOX_PADDING_CM");
  for (const [key, name] of Object.entries({
    mockCodFee: "SHIPPING_MOCK_COD_FEE_PAISE",
    mockExtraKg: "SHIPPING_MOCK_EXTRA_KG_PAISE",
    mockExpressPremium: "SHIPPING_MOCK_EXPRESS_PREMIUM_PAISE",
  })) {
    settings[key] = Number(env[name] || 0);
    if (!Number.isSafeInteger(settings[key]) || settings[key] < 0)
      throw new Error("Invalid " + name);
  }
  settings.rebookEnabled = mode === "mock" || booleanSetting(env, "SHIPPING_REBOOK_ENABLED");
  settings.syncEnabled = booleanSetting(env, "SHIPPING_SYNC_ENABLED");
  settings.cancellationReconciliationEnabled = booleanSetting(
    env,
    "CANCELLATION_RECONCILIATION_ENABLED"
  );
  settings.remittanceSyncEnabled = booleanSetting(env, "REMITTANCE_SYNC_ENABLED");
  settings.remittanceSyncMinutes = Number(env.REMITTANCE_SYNC_INTERVAL_MINUTES || 360);
  if (
    !Number.isInteger(settings.remittanceSyncMinutes) ||
    settings.remittanceSyncMinutes < 1 ||
    settings.remittanceSyncMinutes > 1440
  )
    throw new Error("Invalid REMITTANCE_SYNC_INTERVAL_MINUTES");
  if (mode === "staging" && env.ITHINK_STAGING_REMITTANCE_DETAILS_URL) {
    const url = new URL(env.ITHINK_STAGING_REMITTANCE_DETAILS_URL.trim());
    if (url.href !== bases.staging + "/remittance/get_details.json")
      throw new Error("Unexpected iThink staging remittance details URL");
    settings.remittanceDetailsUrl = url.href;
  }
  settings.syncMinutes = Number(env.SHIPPING_SYNC_INTERVAL_MINUTES || 30);
  if (
    !Number.isInteger(settings.syncMinutes) ||
    settings.syncMinutes < 1 ||
    settings.syncMinutes > 1440
  )
    throw new Error("Invalid SHIPPING_SYNC_INTERVAL_MINUTES");
  return Object.freeze(settings);
}
