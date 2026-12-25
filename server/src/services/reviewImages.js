import Review from "../models/customer/review.model.js";
import ReviewImage from "../models/customer/reviewImage.model.js";
import ApiError from "../utils/apiError.js";
import imagekit from "../utils/imagekit.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export const recordReviewUploads = (owner, uploads) =>
  ReviewImage.insertMany(
    uploads.map(({ url, fileId }) => ({
      _id: url,
      fileId,
      owner,
      cleanupAfter: new Date(Date.now() + DAY_MS),
    })),
  );

async function releaseReviewImages(owner, review, urls) {
  await ReviewImage.updateMany(
    { _id: { $in: urls }, owner, review },
    { $unset: { review: 1 } },
  );
}

export async function withReviewImages(review, images, write) {
  const owner = review.customerAuthUserId;
  const current = new Set(
    review.isNew ? [] : review.images.map(({ url }) => url),
  );
  const added = [];
  try {
    for (const { url } of images) {
      if (current.has(url)) continue;
      const result = await ReviewImage.updateOne(
        {
          _id: url,
          owner,
          review: null,
          cleanupLeaseUntil: null,
          cleanupAfter: { $gt: new Date() },
        },
        { $set: { review: review._id } },
      );
      if (!result.modifiedCount)
        throw new ApiError(400, "Use images uploaded for this review");
      added.push(url);
    }
    return await write(images);
  } catch (error) {
    await releaseReviewImages(owner, review._id, added).catch(() => {});
    throw error;
  }
}

export async function scheduleReviewImageCleanup(review, removedUrls) {
  try {
    await ReviewImage.updateMany(
      {
        _id: { $in: removedUrls },
        owner: review.customerAuthUserId,
        review: review._id,
      },
      { $set: { cleanupAfter: new Date() } },
    );
  } catch {
    console.error("Unable to expedite review image cleanup");
  }
}

async function cleanReviewImages() {
  for (let count = 0; count < 25; count += 1) {
    const now = new Date();
    const image = await ReviewImage.findOneAndUpdate(
      {
        cleanupAfter: { $lte: now },
        $or: [
          { cleanupLeaseUntil: null },
          { cleanupLeaseUntil: { $lte: now } },
        ],
      },
      { $set: { cleanupLeaseUntil: new Date(now.getTime() + DAY_MS) } },
      { sort: { cleanupAfter: 1 }, returnDocument: "before" },
    );
    if (!image) return;
    if (await Review.exists({ "images.url": image._id })) {
      await ReviewImage.updateOne(
        { _id: image._id },
        {
          $set: { cleanupAfter: new Date(now.getTime() + DAY_MS) },
          $unset: { cleanupLeaseUntil: 1 },
        },
      );
      continue;
    }
    try {
      await imagekit.deleteFile(image.fileId);
    } catch (error) {
      if (error.statusCode !== 404 && error.status !== 404) {
        console.error("Review image cleanup failed", { code: error.code });
        continue;
      }
    }
    await ReviewImage.deleteOne({ _id: image._id });
  }
}

export function startReviewImageCleanup() {
  setInterval(() => {
    cleanReviewImages().catch(() =>
      console.error("Review image cleanup could not run"),
    );
  }, 60_000).unref();
}
