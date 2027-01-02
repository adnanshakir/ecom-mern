import express from "express";
import { z } from "zod";
import {
  cancelAdminOrder,
  checkAdminRefund,
  getAdminOrder,
  getAdminOrderStats,
  getAdminOrders,
  markAdminOrderSeen,
  retryAdminRefund,
  updateAdminOrderStatus,
} from "../../controllers/admin/order.controller.js";
import { authenticate } from "../../middleware/authenticate.middleware.js";
import { authorize } from "../../middleware/authorize.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";

const router = express.Router();
router.use(authenticate);
router.get("/stats", getAdminOrderStats);
router.get("/", getAdminOrders);
router.get("/:id", getAdminOrder);
router.post(
  "/:id/cancel",
  authorize("super_admin", "admin"),
  validate(z.strictObject({}).default({})),
  cancelAdminOrder
);
router.post("/:id/refund/status", authorize("super_admin", "admin"), checkAdminRefund);
router.post("/:id/refund/retry", authorize("super_admin", "admin"), retryAdminRefund);
router.patch(
  "/:id/status",
  authorize("super_admin", "admin"),
  validate(z.strictObject({ orderStatus: z.string() })),
  updateAdminOrderStatus
);
router.patch("/:id/seen", authorize("super_admin", "admin"), markAdminOrderSeen);

export default router;
