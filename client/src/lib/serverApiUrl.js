import { serverEnvironment } from "./serverEnvironment.mjs";
import { getApiBaseUrl } from "./apiBaseUrl";

export function getServerApiBaseUrl() {
  const apiUrl = getApiBaseUrl();
  const backend = serverEnvironment.serverApiUrl;
  const production = serverEnvironment.nodeEnv === "production";
  if (backend && new URL(backend).origin !== backend) {
    throw new Error("SERVER_API_URL must be the backend origin");
  }
  const base = backend
    ? `${backend}/api`
    : apiUrl === "/api" && !production
      ? "http://localhost:5000/api"
      : apiUrl;
  const url = new URL(base);
  const local =
    /^(?:localhost\.?$|.*\.localhost\.?$|127\.|0\.|\[(?:::1\]|::\]|::ffff:7f[\da-f]{2}:))/i.test(
      url.hostname
    );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (production && (url.protocol !== "https:" || local))
  ) {
    throw new Error("Configure an absolute HTTPS storefront API URL in production");
  }
  return url.href.replace(/\/+$/, "");
}
