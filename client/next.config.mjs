/** @type {import('next').NextConfig} */
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicApiUrl = process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/+$/, "");
const apiOrigin = process.env.SERVER_API_URL?.trim().replace(/\/+$/, "");

const nextConfig = {
  images: {
    // ImageKit already serves the product assets. Browsers load them directly.
    unoptimized: true,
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
    ];
  },

  async redirects() {
    return [
      { source: "/orders", destination: "/account/orders", permanent: true },
      { source: "/orders/:id", destination: "/account/orders/:id", permanent: true },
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
