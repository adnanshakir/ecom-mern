import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";

export async function withOrderImages(orders) {
  const missing = orders.flatMap((order) => order.items.filter((item) => !item.image));
  if (!missing.length) return orders;
  const ids = (key) => [
    ...new Set(
      missing
        .map((item) => item[key])
        .filter(Boolean)
        .map(String)
    ),
  ];
  const [variants, products] = await Promise.all([
    ProductVariant.find({ _id: { $in: ids("variantId") } })
      .select("images")
      .lean(),
    Product.find({ _id: { $in: ids("product") } })
      .select("images")
      .lean(),
  ]);
  const imageMap = (records) =>
    new Map(records.map((record) => [String(record._id), record.images?.[0]?.url]));
  const byVariant = imageMap(variants);
  const byProduct = imageMap(products);
  return orders.map((order) => ({
    ...order,
    items: order.items.map((item) => ({
      ...item,
      image:
        item.image ||
        byVariant.get(String(item.variantId)) ||
        byProduct.get(String(item.product)) ||
        "",
    })),
  }));
}
