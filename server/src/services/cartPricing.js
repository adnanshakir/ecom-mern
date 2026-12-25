import { checkoutEligibility, shippingRates } from "./shippingQuotes.js";
import crypto from "node:crypto";
import ProductVariant from "../models/admin/productVariant.model.js";
import { config } from "../config/config.js";

const publicImages = (images) => (images || []).map(({ url }) => ({ url }));

export async function priceCart(requestedItems, delivery) {
  const variants = await ProductVariant.find(
    { _id: { $in: requestedItems.map((item) => item.variantId ?? item.variant) }, isActive: true },
    "sku hsnCode price salePrice stock images options product"
  )
    .populate({ path: "product", match: { status: "active" }, select: "name slug images" })
    .lean();
  const variantsById = new Map(variants.map((variant) => [String(variant._id), variant]));
  const requestedQuantities = new Map();
  for (const item of requestedItems) {
    const variantId = String(item.variantId ?? item.variant).toLowerCase();
    requestedQuantities.set(variantId, (requestedQuantities.get(variantId) ?? 0) + item.quantity);
  }
  let subtotalPaise = 0;
  let discountPaise = 0;
  let hasUnavailableItems = false;
  const items = requestedItems.map((item) => {
    const variantId = String(item.variantId ?? item.variant).toLowerCase();
    const { quantity } = item;
    const variant = variantsById.get(variantId);
    if (!variant?.product) {
      hasUnavailableItems = true;
      return { _id: item._id, variantId, quantity, availability: "unavailable" };
    }

    const unitPaise = Math.round((variant.salePrice ?? variant.price) * 100);
    const linePaise = unitPaise * quantity;
    const listLinePaise = Math.max(unitPaise, Math.round(variant.price * 100)) * quantity;
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      !Number.isSafeInteger(linePaise) ||
      linePaise < 0 ||
      !Number.isSafeInteger(subtotalPaise + discountPaise + listLinePaise)
    ) {
      hasUnavailableItems = true;
      return { _id: item._id, variantId, quantity, availability: "unavailable" };
    }
    const availability =
      requestedQuantities.get(variantId) > variant.stock ? "insufficient_stock" : "available";
    hasUnavailableItems ||= availability !== "available";
    subtotalPaise += linePaise;
    discountPaise += listLinePaise - linePaise;
    return {
      _id: item._id,
      variantId,
      quantity,
      availability,
      unitPrice: unitPaise / 100,
      lineTotal: linePaise / 100,
      listLineTotal: listLinePaise / 100,
      variant: {
        _id: variant._id,
        sku: variant.sku,
        hsnCode: variant.hsnCode,
        price: variant.price,
        salePrice: variant.salePrice,
        stock: variant.stock,
        images: publicImages(variant.images),
        options: variant.options,
        product: { ...variant.product, images: publicImages(variant.product.images) },
      },
    };
  });
  const eligibility = delivery?.includeEligibility
    ? await checkoutEligibility(delivery.address)
    : null;
  let deliveryQuote;
  let deliveryError;
  if (delivery && items.length && !hasUnavailableItems && (!eligibility || eligibility[delivery.method])) {
    try {
      deliveryQuote = await shippingRates(items, delivery.address, delivery.method, eligibility);
    } catch (error) {
      if (!eligibility || error.code !== "NO_ELIGIBLE_COURIER") throw error;
      deliveryError = { message: error.message, code: error.code };
    }
  }
  const shippingPaise =
    deliveryQuote?.options[0].chargePaise ?? (items.length ? config.shippingFeePaise : 0);
  const quotedCodFee = delivery?.method === "cod" ? deliveryQuote?.options[0].codFeePaise : 0;
  const codFeePaise =
    Number.isSafeInteger(quotedCodFee) && quotedCodFee >= 0 && quotedCodFee <= shippingPaise
      ? quotedCodFee
      : undefined;
  const totalPaise = subtotalPaise + shippingPaise;
  const hasSafeTotal = Number.isSafeInteger(totalPaise) && totalPaise >= 0;
  // Bind checkout to the priced items, normalized address, and selected carrier option.
  const quoteId = crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        shippingPaise,
        codFeePaise,
        discountPaise,
        ...(delivery ? [delivery.address, delivery.method] : []),
        ...(deliveryQuote
          ? [
              deliveryQuote.mode,
              deliveryQuote.options[0].courier,
              deliveryQuote.options[0].service,
              deliveryQuote.parcel,
            ]
          : []),
        items
          .map(({ variantId, quantity, unitPrice, availability }) => [
            variantId,
            quantity,
            unitPrice,
            availability,
          ])
          .sort(([left], [right]) => left.localeCompare(right)),
      ])
    )
    .digest("hex");
  return {
    items,
    ...(eligibility && { eligibility }),
    ...(deliveryQuote && { delivery: deliveryQuote }),
    ...(deliveryError && { deliveryError }),
    pricing: {
      quoteId,
      currency: "INR",
      subtotal: subtotalPaise / 100,
      listSubtotalPaise: subtotalPaise + discountPaise,
      discountPaise,
      shippingPaise: shippingPaise - (codFeePaise ?? 0),
      ...(codFeePaise !== undefined && { codFeePaise }),
      shipping: shippingPaise / 100,
      total: hasSafeTotal ? totalPaise / 100 : null,
      totalPaise: hasSafeTotal ? totalPaise : null,
      canCheckout:
        items.length > 0 && !hasUnavailableItems && hasSafeTotal && (!delivery || Boolean(deliveryQuote)),
    },
  };
}
