import express from "express";
import {
  createPaymentOrder,
  getCustomerOrders,
  reconcilePayment,
  verifyPayment,
} from "../../controllers/customer/payment.controller.js";
import {
  authenticateCustomer,
  authenticateCustomerSession,
} from "../../middleware/authenticateCustomer.middleware.js";

const router = express.Router();
router.post("/orders", authenticateCustomer, createPaymentOrder);
router.get("/orders", authenticateCustomer, getCustomerOrders);
router.post("/verify", authenticateCustomerSession, verifyPayment);
router.post("/reconcile", authenticateCustomerSession, reconcilePayment);

export default router;
