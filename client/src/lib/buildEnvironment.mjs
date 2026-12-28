// Server/build only: never import this module into a Client Component.
export function loadBuildEnvironment(env) {
  const appEnv = env.APP_ENV || (env.NODE_ENV === "production" ? "production" : "development");
  if (!["development", "testing", "production"].includes(appEnv))
    throw new Error("Invalid APP_ENV");
  if (
    (env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PROJECT_ID) &&
    (!env.APP_ENV || appEnv === "development")
  )
    throw new Error("Railway requires APP_ENV=testing or production");
  if (appEnv !== "development" && env.NODE_ENV !== "production")
    throw new Error("Testing and production require NODE_ENV=production");
  if (appEnv === "development" && env.NODE_ENV === "production")
    throw new Error("Use APP_ENV=testing or production for a production build");
  return { appEnv, serverApiUrl: env.SERVER_API_URL?.trim().replace(/\/+$/, "") };
}
