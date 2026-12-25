import express from "express";
import { rateLimit } from "express-rate-limit";
import { uploadCustomerImage } from "../../controllers/customer/customerImage.controller.js";
import { authenticateCustomer } from "../../middleware/authenticateCustomer.middleware.js";
import { upload } from "../../middleware/upload.middleware.js";

const router = express.Router();

/**
 * @route   POST /api/customers/images/upload
 * @desc    Upload images for customer use (reviews, etc.) — max 4 files
 * @access  Private (authenticateCustomer)
 */
router.post(
  "/upload",
  rateLimit({ windowMs: 60_000, limit: 10 }),
  authenticateCustomer,
  upload.array("image", 4),
  uploadCustomerImage
);

export default router;
