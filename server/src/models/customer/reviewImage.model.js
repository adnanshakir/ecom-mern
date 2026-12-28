import mongoose from "mongoose";

const reviewImageSchema = new mongoose.Schema({
  _id: String,
  fileId: { type: String, required: true },
  owner: { type: String, required: true },
  review: { type: mongoose.Schema.Types.ObjectId, ref: "Review" },
  cleanupLeaseUntil: Date,
  cleanupAfter: { type: Date, required: true, index: true },
});

export default mongoose.model("ReviewImage", reviewImageSchema);
