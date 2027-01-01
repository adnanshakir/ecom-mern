import Product from "../../models/admin/product.model.js";
import Category from "../../models/admin/category.model.js";
import Brand from "../../models/admin/brand.model.js";
import ProductVariant from "../../models/admin/productVariant.model.js";
import { config } from "../../config/config.js";
import { sanitize } from "../../config/logger.js";
import ActivityLog from "../../models/admin/activityLog.model.js";
import ImportJob from "../../models/admin/importJob.model.js";

async function getLowStock(preview) {
  const threshold = config.lowStockThreshold;
  const filter = {
    isActive: { $ne: false },
    $expr: { $lt: ["$stock", { $ifNull: ["$lowStockThreshold", threshold] }] },
  };
  if (!preview) {
    const items = await ProductVariant.find(filter)
      .populate("product", "name")
      .select("sku stock product");
    return { threshold, count: items.length, items };
  }

  const [result] = await ProductVariant.aggregate([
    { $match: filter },
    { $project: { sku: 1, stock: 1, product: 1 } },
    {
      $facet: {
        totals: [{ $count: "count" }],
        items: [{ $sort: { stock: 1, _id: 1 } }, { $limit: 5 }],
      },
    },
  ]);
  const items = await ProductVariant.populate(result.items, { path: "product", select: "name" });
  return { threshold, count: result.totals[0]?.count ?? 0, items };
}

export const getDashboardStats = async (req, res, next) => {
  try {
    const [totalProducts, totalCategories, totalBrands, lowStock, latestActivity, recentImports] =
      await Promise.all([
        Product.countDocuments(),
        Category.countDocuments(),
        Brand.countDocuments(),
        getLowStock(req.query.lowStockPreview === "1"),
        ActivityLog.find().populate("user", "name role").sort({ createdAt: -1 }).limit(10).lean(),
        ImportJob.find()
          .select("fileName status successCount skippedCount totalProducts createdAt user")
          .populate("user", "name role")
          .sort({ createdAt: -1 })
          .limit(5),
      ]);

    res.status(200).json({
      success: true,
      data: {
        totalProducts,
        totalCategories,
        totalBrands,
        lowStock,
        latestActivity: latestActivity.map((entry) => ({
          ...entry,
          description: sanitize(entry.description),
        })),
        recentImports, // last 5 ImportJob docs — status field drives rollback button state
        csvImportStatus: null,
      },
    });
  } catch (err) {
    next(err);
  }
};
