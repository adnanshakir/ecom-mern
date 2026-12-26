import { z } from "zod";
import { indiaDateTime } from "../utils/shippingDates.js";
import { objectId } from "./shared.js";
import ApiError from "../utils/apiError.js";

export const calendarDate = z.iso.date();
const confirmed = z.literal(true, { error: "Confirmation is required" });
const quantity = z.number().int().nonnegative();
export const reattempt = z
  .strictObject({
    attemptId: objectId,
    reattemptDate: calendarDate,
    reattemptTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/)
      .optional(),
    phone: z
      .string()
      .max(24)
      .transform((value) => value.replace(/[\s()-]/g, "").replace(/^\+?91(?=\d{10}$)/, ""))
      .pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a valid Indian mobile number")),
    address: z
      .string()
      .trim()
      .min(10)
      .max(350)
      .regex(/^[^\p{Cc}]+$/u, "Enter a single-line delivery address"),
    addressType: z.enum(["home", "work"]),
  })
  .refine(({ reattemptDate, reattemptTime }) => {
    const now = indiaDateTime();
    return reattemptTime
      ? reattemptDate + "T" + reattemptTime > now
      : reattemptDate > now.slice(0, 10);
  }, "Choose a future delivery date or time in India Standard Time");

export const returnRequest = z.strictObject({
  attemptId: objectId,
  reason: z.string().trim().min(5).max(500),
  confirmed,
});

export const ndrReconciliation = z.strictObject({
  attemptId: objectId,
  claimId: z.uuid().nullable(),
  requestedAt: z.iso.datetime(),
  outcome: z.enum(["accepted", "not_applied"]),
  note: z.string().trim().min(5).max(1000),
});

export const confirm = z.strictObject({ confirmed });
export const receipt = z.strictObject({
  confirmed,
  notes: z.string().trim().max(1000).optional(),
  items: z
    .array(
      z.strictObject({
        index: quantity,
        received: quantity,
        restockable: quantity,
        damaged: quantity,
        missing: quantity,
      }),
    )
    .min(1)
    .max(250),
});
export const pagination = {
  page: z.coerce.number().int().min(1).max(1000).default(1),
};
export const ndrFilters = z.strictObject({
  ...pagination,
  status: z
    .enum([
      "open",
      "reattempt_requested",
      "rto_requested",
      "rto_in_progress",
      "awaiting_receipt",
      "resolved",
      "review",
    ])
    .optional(),
});
export const pageOnly = z.strictObject(pagination);
export const dateBody = z.strictObject({ date: calendarDate });
export const remittanceFilters = z.strictObject({
  ...pagination,
  date: calendarDate,
  search: z.string().trim().max(100).optional(),
});
export const review = z.strictObject({
  id: objectId,
  evidenceVersion: z.uuid().nullable(),
  note: z.string().trim().min(5).max(1000),
});
export const mockRemittance = z.strictObject({
  date: calendarDate,
  scenario: z.enum([
    "matching",
    "missing",
    "mismatch",
    "unknown",
    "duplicate",
    "deductions",
    "multiple",
    "partial",
    "wrong_reference",
  ]),
});
export const validateQuery = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.query);
  if (!result.success)
    return next(new ApiError(400, result.error.issues.map((issue) => issue.message).join(", ")));
  req.shippingQuery = result.data;
  next();
};
