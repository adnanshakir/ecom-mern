import { createMockSmsProvider } from "./providers/mock.provider.js";
import { createMsg91SmsProvider } from "./providers/msg91.provider.js";

export function createSmsService(config, fetchImpl) {
  if (config.provider === "mock") return createMockSmsProvider(config);
  if (config.provider === "msg91") return createMsg91SmsProvider(config, fetchImpl);
  throw new Error("Unsupported SMS provider");
}
