// Server/build configuration. Only named public values belong in publicEnvironment.mjs.
export const serverEnvironment = {
  appEnv:
    process.env.APP_ENV || (process.env.NODE_ENV === "production" ? "production" : "development"),
  nodeEnv: process.env.NODE_ENV,
  serverApiUrl: process.env.SERVER_API_URL?.trim().replace(/\/+$/, ""),
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL?.trim(),
  vercelOrigin: process.env.VERCEL_PROJECT_PRODUCTION_URL,
  vercelEnv: process.env.VERCEL_ENV,
  indexingEnabled: process.env.SEO_INDEXING_ENABLED === "true",
  googleVerification: process.env.GOOGLE_SITE_VERIFICATION?.trim(),
  bingVerification: process.env.BING_SITE_VERIFICATION?.trim(),
};
