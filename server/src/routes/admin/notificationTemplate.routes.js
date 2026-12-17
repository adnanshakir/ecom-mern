import express from "express";
import {
  listTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
} from "../../controllers/adminNotificationController.js";
import { authenticate } from "../../middleware/authenticate.middleware.js";
import { authorize } from "../../middleware/authorize.middleware.js";

const router = express.Router();
const manageTemplates = authorize("super_admin", "admin");

router.get("/", authenticate, listTemplates);
router.post("/", authenticate, manageTemplates, createTemplate);
router.patch("/:id", authenticate, manageTemplates, updateTemplate);
router.delete("/:id", authenticate, manageTemplates, deleteTemplate);

export default router;
