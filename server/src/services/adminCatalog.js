import Category from "../models/admin/category.model.js";
import { config } from "../config/config.js";
import mongoose from "mongoose";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { escapeRegex } from "../utils/escapeRegex.js";
import { shippingReadiness } from "./catalogShipping.js";
import { withShippingReadiness } from "./catalogProducts.js";
import ApiError from "../utils/apiError.js";

const sorts = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  updated: { updatedAt: -1 },
  az: { name: 1 },
  za: { name: -1 },
  cheap: { minPrice: 1 },
  expensive: { minPrice: -1 },
  least: { stock: 1 },
  most: { stock: -1 },
};

const variantLookup = {
  $lookup: {
    from: ProductVariant.collection.name,
    localField: "_id",
    foreignField: "product",
    pipeline: [
      { $match: { isActive: { $ne: false } } },
      {
        $project: {
          stock: 1,
          price: { $ifNull: ["$salePrice", "$price"] },
          low: {
            $and: [
              { $gt: ["$stock", 0] },
              { $lt: ["$stock", { $ifNull: ["$lowStockThreshold", config.lowStockThreshold] }] },
            ],
          },
        },
      },
    ],
    as: "available",
  },
};

export async function queryCatalog(query, selectionOnly = false) {
  const match = {};
  for (const key of ["brand", "category"]) {
    if (query[key])
      match[key] = mongoose.isObjectIdOrHexString(query[key])
        ? new mongoose.Types.ObjectId(query[key])
        : null;
    if (query[key] && !match[key]) match._id = null;
  }
  if (query.categoryTree) {
    const root = String(query.categoryTree).toLowerCase();
    const categories = await Category.find().select("parent").lean();
    const children = Map.groupBy(categories, (c) => String(c.parent));
    const seen = new Set();
    const stack = mongoose.isObjectIdOrHexString(root) ? [root] : [];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(children.get(id) ?? []).map((c) => String(c._id)));
    }
    match.$and = [{ category: { $in: [...seen].map((id) => new mongoose.Types.ObjectId(id)) } }];
  }
  if (query.status) match.status = String(query.status);
  if (query.featured) match.featured = query.featured === "true";
  for (const [key, fallback] of [
    ["paymentPolicy", "all"],
    ["shippingPolicy", "standard"],
  ]) {
    if (query[key])
      match[key] = query[key] === fallback ? { $in: [null, fallback] } : String(query[key]);
  }

  if (query.search) {
    const regex = new RegExp(escapeRegex(String(query.search).slice(0, 200)), "i");
    const ids = await ProductVariant.distinct("product", {
      $or: [{ sku: regex }, { barcode: regex }],
    });
    match.$or = [{ name: regex }, { _id: { $in: ids } }];
  }
  if (["missing", "ready"].includes(query.shipping)) {
    const matches = [];
    const cursor = Product.aggregate([
      { $match: match },
      { $project: { shippingDefaults: 1 } },
      {
        $lookup: {
          from: ProductVariant.collection.name,
          localField: "_id",
          foreignField: "product",
          as: "variants",
          pipeline: [
            { $match: { isActive: { $ne: false } } },
            { $project: { weight: 1, dimensionsCm: 1 } },
          ],
        },
      },
    ]).cursor();
    for await (const p of cursor) {
      const ready = p.variants.length > 0 && p.variants.every((v) => shippingReadiness(v, p).ready);
      if (ready === (query.shipping === "ready")) matches.push(p._id);
    }
    (match.$and ??= []).push({ _id: { $in: matches } });
  }
  const sort = Object.hasOwn(sorts, query.sort) ? sorts[query.sort] : sorts.newest;
  const stages = [{ $match: match }];
  if (query.type) {
    stages.push(
      {
        $lookup: {
          from: ProductVariant.collection.name,
          localField: "_id",
          foreignField: "product",
          as: "typeVariants",
          pipeline: [{ $project: { options: 1, isActive: 1 } }],
        },
      },
      {
        $set: {
          variable: {
            $or: [
              { $gt: [{ $size: { $ifNull: ["$optionTypes", []] } }, 0] },
              {
                $anyElementTrue: [
                  {
                    $map: {
                      input: "$typeVariants",
                      as: "v",
                      in: { $gt: [{ $size: { $ifNull: ["$$v.options", []] } }, 0] },
                    },
                  },
                ],
              },
              {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: "$typeVariants",
                        as: "v",
                        cond: { $ne: ["$$v.isActive", false] },
                      },
                    },
                  },
                  1,
                ],
              },
            ],
          },
        },
      },
      { $match: { variable: query.type === "variable" } }
    );
  }
  if (query.stock || query.minPrice || query.maxPrice || "stock" in sort || "minPrice" in sort) {
    stages.push(variantLookup, {
      $set: { stock: { $sum: "$available.stock" }, minPrice: { $min: "$available.price" } },
    });
    if (query.stock === "low") stages.push({ $match: { "available.low": true } });
    if (query.stock === "out") stages.push({ $match: { stock: 0 } });
    if (query.stock === "in") stages.push({ $match: { stock: { $gt: 0 } } });
    for (const [field, operator] of [
      ["minPrice", "$gte"],
      ["maxPrice", "$lte"],
    ]) {
      if (query[field]) {
        const price = Number(query[field]);
        if (!Number.isFinite(price) || price < 0) throw new ApiError(400, "Invalid price filter");
        stages.push({ $match: { minPrice: { [operator]: price } } });
      }
    }
  }
  if (selectionOnly)
    return (await Product.aggregate([...stages, { $project: { _id: 1 } }])).map((p) => p._id);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 20));
  const page = Math.min(100000, Math.max(1, parseInt(query.page) || 1));
  const [result] = await Product.aggregate([
    ...stages,
    { $sort: { ...sort, _id: 1 } },
    {
      $facet: {
        count: [{ $count: "total" }],
        page: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { _id: 1 } }],
      },
    },
  ]);
  const ids = result.page.map((p) => p._id);
  const [products, variants] = await Promise.all([
    Product.find({ _id: { $in: ids } }).populate("category brand", "name slug"),
    ProductVariant.find({ product: { $in: ids } }),
  ]);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const grouped = Map.groupBy(variants, (v) => String(v.product));
  const total = result.count[0]?.total ?? 0;
  return {
    data: ids
      .filter((id) => byId.has(String(id)))
      .map((id) => withShippingReadiness(byId.get(String(id)), grouped.get(String(id)) ?? [])),
    pagination: { total, page, pages: Math.ceil(total / limit) },
  };
}

export async function entityCounts(field) {
  const stages = [];
  if (field === "brand") stages.push(variantLookup);
  const countIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
  const rows = await Product.aggregate([
    ...stages,
    {
      $group: {
        _id: "$" + field,
        total: { $sum: 1 },
        active: countIf({ $eq: ["$status", "active"] }),
        draft: countIf({ $eq: ["$status", "draft"] }),
        ...(field === "brand" && {
          low: countIf({ $in: [true, "$available.low"] }),
          out: countIf({ $eq: [{ $sum: "$available.stock" }, 0] }),
        }),
      },
    },
  ]);
  return new Map(rows.map((row) => [String(row._id), row]));
}
