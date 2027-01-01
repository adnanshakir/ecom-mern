import express from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { authenticateCustomer } from "../middleware/authenticateCustomer.middleware.js";
import { fulfillmentAdmin } from "../middleware/shippingAuth.js";
import { validate } from "../middleware/validate.middleware.js";
import ReturnRequest from "../models/returnRequest.model.js";
import Order from "../models/customer/order.model.js";
import { objectId } from "../validations/shared.js";
import ApiError from "../utils/apiError.js";
import { indiaDateTime } from "../utils/shippingDates.js";
import { returnReasons, returnTypes } from "../services/returnPolicies.js";
import {
  applyReturnAction,
  assertReturnsEnabled,
  getReturn,
  inspectEligibility,
  openReturn,
  quoteReverse,
  reverseLabel,
  returnListFilter,
  returnStatuses,
  returnView,
} from "../services/returnRequests.js";

const key = z.uuid();
const reason = z.string().trim().min(3).max(1000);
const quantity = z.number().int().min(1).max(10000);
const reference = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[a-zA-Z0-9._:/-]+$/);
const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const occurredAt = date.refine(
  (value) => value.getTime() <= Date.now() + 30000,
  "Invalid future event"
);
const image = z
  .string()
  .max(350000)
  .refine((value) => {
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match) return false;
    const bytes = Buffer.from(match[2], "base64");
    if (bytes.length > 250000 || bytes.toString("base64") !== match[2]) return false;
    if (match[1] === "jpeg") return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    if (match[1] === "png")
      return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  }, "Use a JPEG, PNG, or WebP image up to 250 KB");
const submission = z
  .strictObject({
    key,
    itemIndex: z.number().int().min(0),
    type: z.enum(returnTypes),
    quantity,
    reason: z.enum(returnReasons),
    description: z.string().trim().max(2000).default(""),
    replacementVariantId: objectId.optional(),
    evidence: z.array(image).max(3).default([]),
    assisted: z.boolean().default(false),
  })
  .refine(
    ({ type, replacementVariantId, assisted }) =>
      type === "exchange" ? Boolean(replacementVariantId) || assisted : !replacementVariantId,
    "Select the replacement variant for an exchange"
  );
const fault = z.enum(["timeout", "failure"]).optional();
const confirmation = z.literal(true);
const action = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["review", "complete"]), key }),
  z.strictObject({
    action: z.enum(["approve", "cancel", "cancel_pickup", "initiate_refund"]),
    key,
    confirmed: confirmation,
  }),
  z.strictObject({ action: z.literal("reject"), key, reason, confirmed: confirmation }),
  z.strictObject({ action: z.literal("note"), key, reason }),
  z.strictObject({
    action: z.enum(["schedule_pickup", "retry_pickup"]),
    key,
    confirmed: confirmation,
    scheduledFor: z.iso
      .date()
      .refine(
        (value) => value >= indiaDateTime().slice(0, 10),
        "Choose today or a later pickup date"
      ),
    fault,
  }),
  z.strictObject({
    action: z.literal("receive"),
    key,
    confirmed: confirmation,
    quantity: z.number().int().min(0).max(10000),
  }),
  z.strictObject({
    action: z.literal("inspect"),
    key,
    confirmed: confirmation,
    quantity,
    reason,
    condition: z.enum([
      "sellable",
      "damaged",
      "wrong_item",
      "missing",
      "incomplete",
      "manual_review",
    ]),
  }),
  z.strictObject({
    action: z.literal("resolve"),
    key,
    confirmed: confirmation,
    reason,
    deliveryAt: occurredAt.optional(),
    replacementVariantId: objectId.optional(),
  }),
  z.strictObject({ action: z.literal("settle_cod"), key, confirmed: confirmation, reference }),
  z.strictObject({
    action: z.literal("reselect"),
    key,
    confirmed: confirmation,
    reason,
    replacementVariantId: objectId,
  }),
  z.strictObject({ action: z.literal("dispatch"), key, confirmed: confirmation, fault }),
  z.strictObject({
    action: z.literal("carrier_event"),
    key,
    reference,
    occurredAt,
    leg: z.enum(["reverse", "replacement"]),
    outcome: z.enum([
      "pickup_failed",
      "picked_up",
      "in_transit",
      "received_at_warehouse",
      "delivered",
    ]),
  }),
  z.strictObject({
    action: z.literal("refund_event"),
    key,
    reference,
    occurredAt,
    amountPaise: z.number().int().nonnegative(),
    paymentId: reference,
    outcome: z.enum(["failed", "processed"]),
  }),
]);

const filter = z.strictObject({
  orderId: objectId.optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  type: z.enum(returnTypes).optional(),
  status: z.enum(returnStatuses).optional(),
  queue: z.enum(["approval", "pickup", "inspection", "refund", "replacement"]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  from: date.optional(),
  to: date.optional(),
});

function send(res, data, status = 200) {
  res.status(status).json({ success: true, data });
}

const customerId = (req) => String(req.customerProfile._id);
const mutations = rateLimit({ windowMs: 60000, limit: 60 });
export const customerReturns = express.Router();
export const adminReturns = express.Router();

for (const [router, authentication] of [
  [customerReturns, [authenticateCustomer]],
  [adminReturns, fulfillmentAdmin],
]) {
  router.use(assertReturnsEnabled, ...authentication);
  for (const param of ["id", "orderId"])
    router.param(param, (req, res, next, value) =>
      next(objectId.safeParse(value).success ? undefined : new ApiError(400, "Invalid identifier"))
    );
}

async function list(req, res, admin = false) {
  const parsed = filter.safeParse(req.query);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0].message, "RETURN_FILTER");
  const { page, ...filters } = parsed.data;
  const query = returnListFilter(filters, admin ? null : customerId(req));
  const limit = 20;
  const [rows, total] = await Promise.all([
    ReturnRequest.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ReturnRequest.countDocuments(query),
  ]);
  send(res, { records: rows.map((row) => returnView(row, admin)), total, page, limit });
}

customerReturns.get("/", (req, res) => list(req, res));
customerReturns.get("/orders/:orderId/eligibility", async (req, res) =>
  send(res, await inspectEligibility(req.params.orderId, customerId(req)))
);
customerReturns.post("/orders/:orderId", mutations, validate(submission), async (req, res) =>
  send(res, returnView(await openReturn(req.params.orderId, customerId(req), req.body)), 201)
);
customerReturns.get("/:id", async (req, res) =>
  send(res, returnView(await getReturn(req.params.id, customerId(req))))
);
customerReturns.get("/:id/tracking", async (req, res) => {
  const { reverse, replacement, status } = returnView(
    await getReturn(req.params.id, customerId(req))
  );
  send(res, { reverse, replacement, status });
});
customerReturns.post(
  "/:id/cancel",
  mutations,
  validate(z.strictObject({ key, confirmed: confirmation })),
  async (req, res) =>
    send(
      res,
      returnView(
        await applyReturnAction(
          req.params.id,
          { action: "cancel", ...req.body },
          customerId(req),
          customerId(req)
        )
      )
    )
);

adminReturns.get("/", (req, res) => list(req, res, true));
adminReturns.post("/orders/:orderId", mutations, validate(submission), async (req, res) =>
  send(
    res,
    returnView(await openReturn(req.params.orderId, null, req.body, req.user.id), true),
    201
  )
);
adminReturns.get("/:id", async (req, res) => {
  const entry = await getReturn(req.params.id);
  const order = await Order.findById(entry.order).select(
    "payment.method payment.status payment.paidAt payment.refundStatus payment.refundAmountPaise totalPaise"
  );
  send(res, {
    ...returnView(entry, true),
    payment: order?.payment,
    orderTotalPaise: order?.totalPaise,
  });
});
adminReturns.get("/:id/pickup/quote", async (req, res) =>
  send(res, await quoteReverse(req.params.id))
);
adminReturns.get("/:id/pickup/label", async (req, res) => {
  const label = await reverseLabel(req.params.id);
  res.attachment("mock-pickup-label.txt").type(label.contentType).send(label.content);
});
adminReturns.post("/:id/actions", mutations, validate(action), async (req, res) =>
  send(res, returnView(await applyReturnAction(req.params.id, req.body, req.user.id), true))
);
