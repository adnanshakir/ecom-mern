// Browser-safe configuration only. NEXT_PUBLIC values are embedded by Next at build time.
export function validatePublicApiUrl(raw, production = false) {
  const value = String(raw ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (value === "/api") return value;
  if (!value && !production) return "http://localhost:5000/api";
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("NEXT_PUBLIC_API_URL must be /api or an absolute API URL");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/api" ||
    (production && (url.protocol !== "https:" || /^(localhost|127\.|\[::1\])/.test(url.hostname)))
  )
    throw new Error("NEXT_PUBLIC_API_URL must be a public HTTPS API URL in production");
  return url.href.replace(/\/$/, "");
}

export const publicEnvironment = {
  apiUrl: () =>
    validatePublicApiUrl(process.env.NEXT_PUBLIC_API_URL, process.env.NODE_ENV === "production"),
};
