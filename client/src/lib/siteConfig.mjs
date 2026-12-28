import { serverEnvironment as env } from "./serverEnvironment.mjs";
const fallbackOrigin = "https://fibio.in";
const configuredOrigin = env.siteUrl;
const vercelOrigin = env.vercelOrigin;
export const canIndex =
  env.appEnv !== "testing" &&
  (env.vercelEnv
    ? env.vercelEnv === "production"
    : env.nodeEnv === "production" && env.indexingEnabled);

const site = new URL(
  configuredOrigin || (vercelOrigin ? `https://${vercelOrigin}` : fallbackOrigin)
);
if (
  !["http:", "https:"].includes(site.protocol) ||
  (canIndex && site.protocol !== "https:") ||
  site.pathname !== "/" ||
  site.search ||
  site.hash ||
  site.username ||
  site.password
) {
  throw new Error(
    "NEXT_PUBLIC_SITE_URL must be a site origin using HTTPS when indexing is enabled"
  );
}

export const siteOrigin = site.origin;
export const privatePaths = [
  "/account",
  "/admin",
  "/cart",
  "/checkout",
  "/forgot-password",
  "/profile",
  "/search",
  "/sign-in",
  "/sign-up",
  "/wishlist",
];
