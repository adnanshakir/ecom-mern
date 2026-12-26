import { getApiBaseUrl } from "./apiBaseUrl";

export function getServerApiBaseUrl() {
  const apiUrl = getApiBaseUrl();
  if (apiUrl !== "/api") return apiUrl;
  const backend = process.env.SERVER_API_URL?.trim() || "http://localhost:5000";
  return `${backend.replace(/\/+$/, "")}/api`;
}
