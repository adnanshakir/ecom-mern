import express from "express";
import {
  getAudienceCount,
  createNotification,
  cancelNotification,
  endTicker,
  listNotifications,
} from "../../controllers/adminNotificationController.js";
import { authenticate } from "../../middleware/authenticate.middleware.js";
import { authorize } from "../../middleware/authorize.middleware.js";

const router = express.Router();
const manageNotifications = authorize("super_admin", "admin");

router.get("/", authenticate, listNotifications);
router.post("/", authenticate, manageNotifications, createNotification);
router.post("/audience-count", authenticate, getAudienceCount);
router.patch("/:id/cancel", authenticate, manageNotifications, cancelNotification);
router.patch("/:id/end-ticker", authenticate, manageNotifications, endTicker);

export default router;
