import mongoose from "mongoose";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import InventoryMovement from "../models/admin/inventoryMovement.model.js";
import { config } from "../config/config.js";
import ApiError from "../utils/apiError.js";
import { escapeRegex } from "../utils/escapeRegex.js";

export async function inventoryOverview(query, { exportCsv = false } = {}) {
  const page = Math.min(100_000, Math.max(1, Number.parseInt(query.page, 10) || 1));
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 25));
  const productMatch = {};
  const variantMatch = {};
  if (query.variant) {
    if (!mongoose.isObjectIdOrHexString(query.variant)) throw new ApiError(400, "Invalid variant");
    variantMatch._id = new mongoose.Types.ObjectId(query.variant);
  }
  for (const field of ["category", "brand"]) {
    if (query[field]) {
      if (!mongoose.isObjectIdOrHexString(query[field]))
        throw new ApiError(400, `Invalid ${field}`);
      productMatch[`product.${field}`] = new mongoose.Types.ObjectId(query[field]);
    }
  }
  if (query.ids && exportCsv) {
    const ids = typeof query.ids === "string" ? query.ids.split(",") : [];
    if (!ids.length || ids.length > 100 || ids.some((id) => !mongoose.isObjectIdOrHexString(id)))
      throw new ApiError(400, "Invalid selected inventory rows");
    variantMatch._id = { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) };
  }
  if (typeof query.search === "string" && query.search.trim()) {
    const search = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    productMatch.$or = [{ sku: search }, { "product.name": search }];
  }
  const stockFilters = {
    inactive: { active: false },
    out: { active: true, stock: { $lte: 0 } },
    low: { active: true, stock: { $gt: 0 }, $expr: { $lt: ["$stock", "$threshold"] } },
    in: { active: true, stock: { $gt: 0 } },
  };
  const sortKeys = { name: "product.name", sku: "sku", stock: "stock" };
  const key = Object.hasOwn(sortKeys, query.sort) ? sortKeys[query.sort] : sortKeys.name;
  const rows = [
    { $sort: { [key]: query.direction === "desc" ? -1 : 1, _id: 1 } },
    ...(exportCsv ? [] : [{ $skip: (page - 1) * limit }, { $limit: limit }]),
    {
      $lookup: {
        from: InventoryMovement.collection.name,
        localField: "_id",
        foreignField: "variant",
        as: "latestMovement",
        pipeline: [
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 1 },
          { $project: { createdAt: 1 } },
        ],
      },
    },
    {
      $project: {
        sku: 1,
        options: 1,
        stock: 1,
        active: 1,
        threshold: 1,
        product: 1,
        lastInventoryUpdate: { $first: "$latestMovement.createdAt" },
      },
    },
  ];
  const pipeline = [
    { $match: variantMatch },
    {
      $lookup: {
        from: Product.collection.name,
        localField: "product",
        foreignField: "_id",
        as: "product",
        pipeline: [
          {
            $project: {
              name: 1,
              category: 1,
              brand: 1,
              status: 1,
              thumbnail: { $first: "$images.url" },
            },
          },
        ],
      },
    },
    { $unwind: "$product" },
    { $match: productMatch },
    {
      $set: {
        threshold: { $ifNull: ["$lowStockThreshold", config.lowStockThreshold] },
        active: { $and: [{ $ne: ["$isActive", false] }, { $ne: ["$product.status", "archived"] }] },
      },
    },
    { $match: Object.hasOwn(stockFilters, query.stock) ? stockFilters[query.stock] : {} },
  ];
  if (exportCsv) return ProductVariant.aggregate([...pipeline, ...rows]).cursor({ batchSize: 100 });
  const [result] = await ProductVariant.aggregate([
    ...pipeline,
    { $facet: { rows, count: [{ $count: "total" }] } },
  ]);
  const total = result.count[0]?.total ?? 0;
  return { data: result.rows, pagination: { page, total, pages: Math.ceil(total / limit) } };
}
