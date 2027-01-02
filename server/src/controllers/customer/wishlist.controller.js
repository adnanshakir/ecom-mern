import Wishlist from "../../models/customer/wishlist.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import Product from "../../models/admin/product.model.js";
import { productGallery, resolveVariantImages } from "../../services/catalogImages.js";
import ApiError from "../../utils/apiError.js";

// ── Shared helper: attach lightweight variant data to populated products ──────
async function attachVariants(products, preferences) {
  if (!products.length) return products;
  const productIds = products.map((p) => p._id);
  const variants = await ProductVariant.find(
    { product: { $in: productIds }, isActive: true },
    "_id product price salePrice stock minPurchaseQuantity maxPurchaseQuantity images options"
  );
  const variantMap = {};
  for (const v of variants) {
    const key = v.product.toString();
    if (!variantMap[key]) variantMap[key] = [];
    variantMap[key].push(v);
  }
  return products.map(({ attributeGalleries, ...product }) => {
    const id = product._id.toString();
    const entries = variantMap[id] ?? [];
    const preferred = entries.find((variant) => String(variant._id) === String(preferences?.[id]));
    const catalogProduct = { ...product, attributeGalleries };
    const images = preferred
      ? resolveVariantImages(catalogProduct, preferred)
      : productGallery(catalogProduct, entries);
    return {
      ...product,
      selectedVariantId: preferred?._id,
      selectedVariantUnavailable: Boolean(preferences?.[id] && !preferred),
      images: images?.map(({ url }) => ({ url })),
      variants: entries.map(
        ({ _id, price, salePrice, stock, minPurchaseQuantity, maxPurchaseQuantity }) => ({
          _id,
          price,
          salePrice,
          stock,
          minPurchaseQuantity,
          maxPurchaseQuantity,
        })
      ),
    };
  });
}

// ── Shared helper: populate + attach variants, return plain object ─────────────
async function populatedWishlist(wishlistId) {
  const doc = await Wishlist.findById(wishlistId).populate({
    path: "products",
    match: { status: "active" },
    select: "name slug images attributeGalleries brand category status",
  });
  const { variantPreferences, ...obj } = doc.toObject({ flattenMaps: true });
  obj.products = await attachVariants(obj.products, variantPreferences);
  return obj;
}

// ---------------- GET /api/customers/wishlist ----------------
export const getWishlist = async (req, res, next) => {
  try {
    let wishlist = await Wishlist.findOne({ customer: req.customerProfile._id });

    if (!wishlist) {
      // find-or-create: return empty wishlist instead of 404
      wishlist = await Wishlist.create({ customer: req.customerProfile._id, products: [] });
    }

    const data = await populatedWishlist(wishlist._id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---------------- POST /api/customers/wishlist/items ----------------
export const addToWishlist = async (req, res, next) => {
  try {
    const { variantId } = req.body;
    const productId = req.body.productId.toLowerCase();

    const product = await Product.findById(productId);
    if (!product) throw new ApiError(404, "Product not found");
    if (product.status !== "active") throw new ApiError(400, "Product is not available");

    if (
      variantId &&
      !(await ProductVariant.exists({ _id: variantId, product: productId, isActive: true }))
    )
      throw new ApiError(400, "The selected variant is unavailable");
    const wishlist = await Wishlist.findOneAndUpdate(
      { customer: req.customerProfile._id },
      {
        $addToSet: { products: productId },
        ...(variantId && { $set: { ["variantPreferences." + productId]: variantId } }),
      },
      { upsert: true, returnDocument: "after" }
    );
    const data = await populatedWishlist(wishlist._id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---------------- DELETE /api/customers/wishlist/items/:productId ----------------
export const removeFromWishlist = async (req, res, next) => {
  try {
    const productId = req.params.productId.toLowerCase();
    if (!/^[a-f\d]{24}$/.test(productId)) throw new ApiError(400, "Invalid product ID");
    const wishlist = await Wishlist.findOneAndUpdate(
      { customer: req.customerProfile._id },
      {
        $pull: { products: productId },
        $unset: { ["variantPreferences." + productId]: 1 },
      }
    );
    if (!wishlist) throw new ApiError(404, "Wishlist not found");
    const data = await populatedWishlist(wishlist._id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---------------- POST /api/customers/wishlist/merge ----------------
// Merges guest wishlist products (from localStorage) into the customer's authenticated wishlist
export const mergeWishlist = async (req, res, next) => {
  try {
    const { productIds = [], preferences = [] } = req.body;

    let wishlist = await Wishlist.findOne({ customer: req.customerProfile._id });
    if (!wishlist) {
      wishlist = await Wishlist.create({ customer: req.customerProfile._id, products: [] });
    }

    if (Array.isArray(productIds) && productIds.length > 0) {
      const validProducts = await Product.find({
        _id: { $in: productIds },
        status: "active",
      }).select("_id");

      const validIdStrings = new Set(validProducts.map((p) => p._id.toString()));
      const validVariants = await ProductVariant.find({
        _id: { $in: preferences.map(({ variantId }) => variantId) },
        product: { $in: [...validIdStrings] },
        isActive: true,
      })
        .select("product")
        .lean();
      const validPreferences = new Map(
        validVariants.map(({ _id, product }) => [String(_id), String(product)])
      );
      const set = {};
      for (const { variantId, productId } of preferences) {
        const id = productId.toLowerCase();
        if (
          !wishlist.variantPreferences?.has(id) &&
          validPreferences.get(variantId.toLowerCase()) === id
        )
          set["variantPreferences." + id] = variantId;
      }
      await Wishlist.updateOne(
        { _id: wishlist._id },
        {
          $addToSet: { products: { $each: [...validIdStrings] } },
          ...(Object.keys(set).length > 0 && { $set: set }),
        }
      );
    }

    const data = await populatedWishlist(wishlist._id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
