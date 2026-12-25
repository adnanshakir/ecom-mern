import imagekit from "../../utils/imagekit.js";
import ApiError from "../../utils/apiError.js";
import { recordReviewUploads } from "../../services/reviewImages.js";
import { randomUUID } from "node:crypto";

function imageExtension(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png";
  if (buffer.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "jpg";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP")
    return "webp";
  throw new ApiError(400, "Only JPEG, PNG, and WebP images are allowed");
}

/**
 * Upload images for customer use (reviews, profile, etc.)
 * Reuses the same ImageKit infrastructure as admin uploads,
 * but stores files in a separate folder for isolation.
 *
 * Uses Promise.allSettled so that if any upload fails, we clean up
 * all successfully uploaded files to prevent orphaned assets.
 */
export const uploadCustomerImage = async (req, res, next) => {
  try {
    if (!req.files || req.files.length === 0) {
      throw new ApiError(400, "No image files provided");
    }

    const images = req.files.map(({ buffer }) => ({ buffer, extension: imageExtension(buffer) }));
    const results = await Promise.allSettled(
      images.map(({ buffer, extension }) =>
        imagekit.upload({
          file: buffer.toString("base64"),
          fileName: `${randomUUID()}.${extension}`,
          folder: "/ecommerce/reviews",
        })
      )
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    // If any upload failed, clean up all successful ones and forward the error
    if (rejected.length > 0) {
      // Best-effort cleanup — don't let cleanup failures mask the original error
      await Promise.allSettled(
        fulfilled.filter((r) => r.value?.fileId).map((r) => imagekit.deleteFile(r.value.fileId))
      );

      throw new ApiError(502, "One or more image uploads failed");
    }

    try {
      await recordReviewUploads(
        req.customer.id,
        fulfilled.map(({ value }) => value)
      );
    } catch (error) {
      await Promise.allSettled(fulfilled.map(({ value }) => imagekit.deleteFile(value.fileId)));
      throw error;
    }

    res.status(201).json({
      success: true,
      data: fulfilled.map((r) => ({
        url: r.value.url,
        name: r.value.name,
      })),
    });
  } catch (err) {
    next(err);
  }
};
