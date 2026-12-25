import { z } from "zod";

export const deleteAccountSchema = z.object({
  otp: z.string().regex(/^\d{6}$/, "Enter a six-digit verification code"),
});
