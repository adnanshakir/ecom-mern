/**
 * Ensures the given redirect path is safe and relative to avoid open-redirect vulnerabilities.
 * @param {string|null} fromParam - The 'from' search query parameter.
 * @returns {string} Safe relative path (e.g. "/cart" or "/")
 */
export function getSafeRedirectUrl(fromParam) {
  if (!fromParam || typeof fromParam !== "string") return "/";
  const trimmed = fromParam.trim();
  // Safe relative paths must start with a single "/" and NOT "//" or "http:" / "https:"
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes(":")) {
    return trimmed;
  }
  return "/";
}

/**
 * Ensures post-login admin redirect stays strictly inside /admin or /admin/*
 * and rejects protocol-relative, backslash, external, traversal, or /admin/login paths.
 * @param {string|null} fromParam - The 'from' search query parameter.
 * @returns {string} Safe admin route (defaults to "/admin/dashboard")
 */
export function getSafeAdminRedirectUrl(fromParam) {
  if (!fromParam || typeof fromParam !== "string") return "/admin/dashboard";
  const trimmed = fromParam.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/admin/dashboard";
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") return "/admin/dashboard";

    const decodedPath = decodeURIComponent(parsed.pathname);
    const hasTraversal =
      trimmed.split(/[/?#]/).includes("..") || decodedPath.split("/").includes("..");
    const path = parsed.pathname;

    if (
      hasTraversal ||
      path === "/admin/login" ||
      path.startsWith("/admin/login/") ||
      (path !== "/admin" && !path.startsWith("/admin/"))
    ) {
      return "/admin/dashboard";
    }

    return `${path}${parsed.search}${parsed.hash}`;
  } catch {
    return "/admin/dashboard";
  }
}
