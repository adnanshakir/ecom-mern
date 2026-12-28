import { publicEnvironment } from "./publicEnvironment.mjs";

export const getApiBaseUrl = () => publicEnvironment.apiUrl();
export const getAuthBaseUrl = () => {
  const apiUrl = getApiBaseUrl();
  return apiUrl === "/api" ? undefined : apiUrl.replace(/\/api$/, "");
};
