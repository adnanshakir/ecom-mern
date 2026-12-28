import { canIndex, siteOrigin } from "@/lib/siteConfig.mjs";

export default function robots() {
  if (process.env.NODE_ENV === "development") {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    ...(canIndex && { sitemap: `${siteOrigin}/sitemap.xml` }),
  };
}
