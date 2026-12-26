import express from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "../config/config.js";
import { validate } from "../middleware/validate.middleware.js";
import { authenticateCustomer } from "../middleware/authenticateCustomer.middleware.js";
import { shipmentReader, fulfillmentAdmin as admin } from "../middleware/shippingAuth.js";
import * as schema from "../validations/shipping.js";
import * as shipping from "../controllers/shipping.controller.js";
import * as operation from "../controllers/shippingOperations.controller.js";
import * as operations from "../validations/shippingOperations.js";
import { validateQuery } from "../validations/shippingOperations.js";

const router = express.Router();
router.use(
  rateLimit({
    windowMs: 60000,
    limit: 60,
    skip: () => config.isTest,
    message: { success: false, message: "Too many shipping requests" },
  }),
);
router.param("orderId", schema.orderParam);
router.post("/serviceability", validate(schema.pincode), shipping.serviceability);
router.post("/rates", authenticateCustomer, validate(schema.rates), shipping.rates);
router.post("/create", ...admin, validate(schema.booking), shipping.book);
router.get("/warehouses", ...admin, shipping.warehouses);
router.get("/ndr", ...admin, validateQuery(operations.ndrFilters), operation.failures);
router.get("/operations/alerts", ...admin, operation.alerts);
router.get(
  "/remittances",
  ...admin,
  validateQuery(operations.remittanceFilters),
  operation.summaries,
);
router.get(
  "/remittances/details",
  ...admin,
  validateQuery(operations.remittanceFilters),
  operation.details,
);
router.get("/remittances/pending", ...admin, validateQuery(operations.pageOnly), operation.pending);
router.post("/remittances/sync", ...admin, validate(operations.dateBody), operation.sync);
router.post("/remittances/review", ...admin, validate(operations.review), operation.review);
router.get("/:orderId/ndr", ...admin, operation.history);
router.post(
  "/:orderId/ndr/reattempt",
  ...admin,
  validate(operations.reattempt),
  operation.action("reattempt"),
);
router.post(
  "/:orderId/ndr/rto",
  ...admin,
  validate(operations.returnRequest),
  operation.action("rto"),
);
router.post(
  "/:orderId/ndr/reconcile",
  ...admin,
  validate(operations.ndrReconciliation),
  operation.reconcile,
);
router.post("/:orderId/rto/receive", ...admin, validate(operations.receipt), operation.receive);
router.post("/:orderId/rto/refund", ...admin, validate(operations.confirm), operation.refund);
router.post(
  "/:orderId/cod/confirm-collection",
  ...admin,
  validate(operations.confirm),
  operation.collection,
);
router.get("/:orderId/track", shipmentReader, shipping.track);
router.get("/:orderId/invoice", shipmentReader, shipping.document("invoice"));
router.get("/:orderId/label", ...admin, shipping.document("label"));
router.get("/:orderId/manifest", ...admin, shipping.document("manifest"));
router.get("/:orderId/details", ...admin, shipping.details);
router.get("/:orderId/awb", ...admin, shipping.awb);
router.post("/:orderId/sync", ...admin, shipping.track);
router.post("/:orderId/cancel", ...admin, shipping.cancel);
if (schema.mockControls) {
  router.patch("/mock/:orderId/status", ...admin, validate(schema.control), shipping.control);
  router.patch(
    "/mock/remittances",
    ...admin,
    validate(operations.mockRemittance),
    operation.mockScenario,
  );
}
export default router;
