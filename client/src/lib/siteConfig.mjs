const fallbackOrigin = "https://ecom-mern-blue.vercel.app";
const configuredOrigin = process.env.NEXT_PUBLIC_SITE_URL?.trim();
const vercelOrigin = process.env.VERCEL_PROJECT_PRODUCTION_URL;

export const canIndex = process.env.VERCEL_ENV
  ? process.env.VERCEL_ENV === "production"
  : process.env.NODE_ENV === "production" && process.env.SEO_INDEXING_ENABLED === "true";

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
