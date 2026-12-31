/** @type {import('next').NextConfig} */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBuildEnvironment } from "./src/lib/buildEnvironment.mjs";
import { validatePublicApiUrl } from "./src/lib/publicEnvironment.mjs";
import { canIndex, privatePaths } from "./src/lib/siteConfig.mjs";

const buildEnvironment = loadBuildEnvironment(process.env);
const publicApiUrl = validatePublicApiUrl(
  process.env.NEXT_PUBLIC_API_URL,
  process.env.NODE_ENV === "production"
);
const apiOrigin = buildEnvironment.serverApiUrl;

const nextConfig = {
  agentRules: false,
  ...(process.env.FIBIO_E2E === "auth" && { distDir: ".next-e2e-auth" }),
  ...(process.env.FIBIO_E2E === "manual" && { distDir: ".next-e2e-manual" }),
  ...(process.env.FIBIO_E2E === "1" && { distDir: ".next-e2e" }),

  experimental: {
    agentUpgrade: false,
  },

  turbopack: {
    root: path.dirname(fileURLToPath(import.meta.url)),
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      ...(!canIndex ? ["/:path*"] : privatePaths.map((route) => `${route}/:path*`)).map(
        (source) => ({
          source,
          headers: [{ key: "X-Robots-Tag", value: "noindex" }],
        })
      ),
    ];
  },
  async redirects() {
    return [
      {
        source: "/category/allcategories",
        destination: "/category/all",
        permanent: true,
      },
      { source: "/products", destination: "/category/all", permanent: true },
      { source: "/profile", destination: "/account/profile", permanent: true },
      { source: "/forgot-password", destination: "/sign-in", permanent: true },
    ];
  },

  async rewrites() {
    if (publicApiUrl !== "/api") return [];
    const backend = new URL(
      apiOrigin || (process.env.NODE_ENV === "production" ? "" : "http://localhost:5000")
    );
    if (
      backend.origin !== backend.href.replace(/\/$/, "") ||
      !["http:", "https:"].includes(backend.protocol) ||
      (process.env.NODE_ENV === "production" && backend.protocol !== "https:")
    ) {
      throw new Error("SERVER_API_URL must be a backend HTTP(S) origin using HTTPS in production");
    }
    return [
      {
        source: "/api/:path*",
        destination: `${backend.origin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
