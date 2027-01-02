import mongoose from "mongoose";

const wishlistSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerProfile",
      required: true,
      unique: true, // one wishlist per customer
    },
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: "Product" }],
    variantPreferences: { type: Map, of: mongoose.Schema.Types.ObjectId },
  },
  { timestamps: true }
);

const Wishlist = mongoose.model("Wishlist", wishlistSchema);
export default Wishlist;
