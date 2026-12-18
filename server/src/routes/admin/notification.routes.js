import express from "express";
import {
  resolveImage,
  getAudienceCount,
  createNotification,
  cancelNotification,
  endTicker,
  listNotifications,
  deleteNotification,
  bulkDeleteNotifications,
} from "../../controllers/admin/notification.controller.js";
import { authenticate } from "../../middleware/authenticate.middleware.js";
import { authorize } from "../../middleware/authorize.middleware.js";

const router = express.Router();
const manageNotifications = authorize("super_admin", "admin");

router.use(authenticate, manageNotifications);

router.get("/", listNotifications);
router.post("/", createNotification);
router.delete("/", bulkDeleteNotifications);
router.post("/audience-count", getAudienceCount);
router.post("/resolve-image", resolveImage);
router.patch("/:id/cancel", cancelNotification);
router.patch("/:id/end-ticker", endTicker);
router.delete("/:id", deleteNotification);

export default router;
