import { cancelOrder } from "../../services/orderCancellation.js";
import {
  customerOrderDetail,
  retryPayment,
} from "../../controllers/customer/payment.controller.js";
import express from "express";
import {
  createPaymentOrder,
  getCustomerOrders,
  quoteCheckout,
  reconcilePayment,
  verifyPayment,
} from "../../controllers/customer/payment.controller.js";
import {
  authenticateCustomer,
  authenticateCustomerSession,
} from "../../middleware/authenticateCustomer.middleware.js";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "../../config/config.js";
import { validate } from "../../middleware/validate.middleware.js";
import { objectId } from "../../validations/shared.js";
import { cartLineSchema } from "../../validations/customer/cart.validation.js";

const router = express.Router();
router.param("id", (req, res, next, id) =>
  objectId.safeParse(id).success
    ? next()
    : res.status(400).json({ success: false, message: "Invalid order ID" })
);
const checkoutSelection = cartLineSchema
  .partial()
  .extend({
    addressId: objectId.optional(),
    paymentMethod: z.literal("prepaid", "Online prepaid payment is required").optional(),
  })
  .refine(
    ({ variantId, quantity }) => (variantId === undefined) === (quantity === undefined),
    "Supply a variant and quantity together"
  );
const paymentOrderSchema = checkoutSelection.safeExtend({
  addressId: objectId.transform((id) => id.toLowerCase()),
  quoteId: z
    .string()
    .regex(/^[a-f\d]{64}$/)
    .optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
const gatewayLimiter = rateLimit({ windowMs: 60_000, limit: 40, skip: () => config.isTest });
router.post("/quote", authenticateCustomer, validate(checkoutSelection), quoteCheckout);
router.post(
  "/orders",
  gatewayLimiter,
  authenticateCustomer,
  validate(paymentOrderSchema),
  createPaymentOrder
);
router.post("/orders/:id/retry", gatewayLimiter, authenticateCustomer, retryPayment);
router.get("/orders/:id", authenticateCustomer, customerOrderDetail);
router.post(
  "/orders/:id/cancel",
  gatewayLimiter,
  authenticateCustomer,
  validate(z.strictObject({}).default({})),
  async (req, res) => {
    const order = await cancelOrder(req.params.id, undefined, req.customerProfile._id);
    res.json({ success: true, data: { orderStatus: order.orderStatus } });
  }
);
router.get("/orders", authenticateCustomer, getCustomerOrders);
router.post("/verify", gatewayLimiter, authenticateCustomerSession, verifyPayment);
router.post("/reconcile", gatewayLimiter, authenticateCustomerSession, reconcilePayment);

export default router;
