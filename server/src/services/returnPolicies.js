import { z } from "zod";
import { config } from "../config/config.js";

export const returnTypes = ["return", "replacement", "exchange"];
export const returnReasons = [
  "damaged",
  "defective",
  "wrong_item",
  "missing_parts",
  "fit",
  "changed_mind",
  "other",
];
export const returnTerms = z.strictObject({
  types: z.array(z.enum(returnTypes)).max(returnTypes.length),
  windowDays: z.number().int().min(1).max(3650),
  reasons: z.array(z.enum(returnReasons)).max(returnReasons.length).optional(),
});
export const returnPolicySchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("disabled") }),
  z.strictObject({ mode: z.literal("inherit") }),
  returnTerms.extend({ mode: z.literal("custom") }),
]);

export function effectiveReturnPolicy(policy) {
  if (policy?.mode === "custom") {
    const parsed = returnPolicySchema.safeParse(policy);
    if (parsed.success)
      return {
        types: parsed.data.types,
        windowDays: parsed.data.windowDays,
        reasons: parsed.data.reasons ?? [],
      };
  }
  if (policy?.mode === "inherit" && config.returns.defaults) return config.returns.defaults;
  return { types: [], windowDays: 0, reasons: [] };
}
