import express from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { config } from "../config/config.js";
import { authenticate } from "../middleware/authenticate.middleware.js";
import { authorize } from "../middleware/authorize.middleware.js";
import { authenticateCustomer } from "../middleware/authenticateCustomer.middleware.js";
import { validate } from "../middleware/validate.middleware.js";
import { objectId } from "../validations/shared.js";
import Order from "../models/customer/order.model.js";
import Cart from "../models/customer/cart.model.js";
import ApiError from "../utils/apiError.js";
import { shippingRates, provider } from "../services/shippingQuotes.js";
import {
  createShipment,
  trackShipment,
  cancelShipment,
  findShipment,
  mockControl,
} from "../services/shipping.js";
import { lifecycle } from "../providers/shipping/mock.js";

const router = express.Router();
const admins = [authenticate, authorize("super_admin", "admin")];
const mockControls = config.shipping.mode === "mock" && !config.isProduction;
const fault = z.enum(["failure", "timeout"]);
const method = z.enum(["prepaid", "cod"]);
const send = (res, data) => res.json({ success: true, mode: config.shipping.mode, data });
router.use(
  rateLimit({
    windowMs: 60_000,
    limit: 60,
    skip: () => config.isTest,
    message: { success: false, message: "Too many shipping requests" },
  })
);
router.param("orderId", (req, res, next, id) =>
  next(objectId.safeParse(id).success ? undefined : new ApiError(400, "Invalid order reference"))
);

router.post(
  "/serviceability",
  validate(z.strictObject({ pincode: z.string().regex(/^[1-9]\d{5}$/, "Invalid pincode") })),
  async (req, res) => {
    send(res, await provider.checkServiceability(req.body.pincode));
  }
);
router.post(
  "/rates",
  authenticateCustomer,
  validate(
    z
      .strictObject({
        orderId: objectId.optional(),
        addressId: objectId.optional(),
        paymentMethod: method.optional(),
      })
      .refine(
        (b) => Boolean(b.orderId) !== Boolean(b.addressId),
        "Supply an order ID or a saved cart delivery address ID"
      )
  ),
  async (req, res) => {
    const { orderId, addressId, paymentMethod } = req.body;
    if (orderId) {
      const order = await Order.findOne({ _id: orderId, customer: req.customerProfile._id });
      if (!order) throw new ApiError(404, "Order not found");
      return send(
        res,
        await shippingRates(
          order.items,
          order.shippingAddress,
          paymentMethod || (order.payment.method === "cod" ? "cod" : "prepaid")
        )
      );
    }
    const address = req.customerProfile.addresses.id(addressId);
    if (!address) throw new ApiError(404, "Address not found");
    const cart = await Cart.findOne({ customer: req.customerProfile._id }).lean();
    send(
      res,
      await shippingRates(
        (cart?.items || []).map((i) => ({ variantId: i.variant, quantity: i.quantity })),
        address,
        paymentMethod || "prepaid"
      )
    );
  }
);
router.post(
  "/create",
  ...admins,
  validate(z.strictObject({ orderId: objectId, ...(mockControls && { fault: fault.optional() }) })),
  async (req, res) => {
    send(res.status(201), await createShipment(req.body.orderId, req.body.fault));
  }
);
router.get("/warehouses", ...admins, async (req, res) => send(res, await provider.getWarehouses()));
router.get(
  "/:orderId/track",
  (req, res, next) =>
    req.headers.authorization
      ? authenticate(req, res, (err) => (err ? next(err) : admins[1](req, res, next)))
      : authenticateCustomer(req, res, next),
  async (req, res) => {
    if (
      req.customerProfile &&
      !(await Order.exists({ _id: req.params.orderId, customer: req.customerProfile._id }))
    )
      throw new ApiError(404, "Order not found");
    send(res, await trackShipment(req.params.orderId));
  }
);
router.get("/:orderId/label", ...admins, async (req, res) => {
  const s = await findShipment(req.params.orderId);
  if (!s.awb || s.status === "cancelled") throw new ApiError(409, "Shipping label unavailable");
  send(res, await provider.getShippingLabel(s));
});
router.post("/:orderId/cancel", ...admins, async (req, res) => {
  const shipment = await cancelShipment(req.params.orderId);
  send(res.status(shipment.cancellationPending ? 202 : 200), shipment);
});
if (mockControls)
  router.patch(
    "/mock/:orderId/status",
    ...admins,
    validate(
      z
        .strictObject({ status: z.enum(lifecycle).optional(), fault: fault.nullable().optional() })
        .refine((b) => Object.keys(b).length > 0)
    ),
    async (req, res) => send(res, await mockControl(req.params.orderId, req.body))
  );
export default router;
