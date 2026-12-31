import { checkoutEligibility, shippingRates } from "./shippingQuotes.js";
import crypto from "node:crypto";
import ProductVariant from "../models/admin/productVariant.model.js";
import { config } from "../config/config.js";
import { logger } from "../config/logger.js";
import Cart from "../models/customer/cart.model.js";
import ApiError from "../utils/apiError.js";
import { qualifiesForPaymentTestShipping } from "./paymentTestShipping.js";
import { normalizeShippingAddress } from "../utils/shippingAddress.js";
import { applyFreeShipping, assertPaymentMethod, paymentEligibility } from "./catalogPolicies.js";

const publicImages = (images) => (images || []).map(({ url }) => ({ url }));

export async function priceCart(requestedItems, delivery, customerProfile) {
  const variants = await ProductVariant.find(
    { _id: { $in: requestedItems.map((item) => item.variantId ?? item.variant) }, isActive: true },
    "sku hsnCode gstRate price salePrice stock images options product minPurchaseQuantity maxPurchaseQuantity"
  )
    .populate({
      path: "product",
      match: { status: "active" },
      select: "name slug images paymentPolicy shippingPolicy returnPolicy",
    })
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
    const requested = requestedQuantities.get(variantId);
    const quantityRestricted =
      requested < (variant.minPurchaseQuantity ?? 1) ||
      requested > (variant.maxPurchaseQuantity ?? Infinity);
    const availability = quantityRestricted
      ? "unavailable"
      : requestedQuantities.get(variantId) > variant.stock
        ? "insufficient_stock"
        : "available";
    hasUnavailableItems ||= availability !== "available";
    subtotalPaise += linePaise;
    discountPaise += listLinePaise - linePaise;
    return {
      _id: item._id,
      variantId,
      quantity,
      availability,
      ...(quantityRestricted && {
        quantityLimits: {
          minimum: variant.minPurchaseQuantity ?? 1,
          maximum: variant.maxPurchaseQuantity ?? null,
        },
      }),
      unitPrice: unitPaise / 100,
      lineTotal: linePaise / 100,
      listLineTotal: listLinePaise / 100,
      variant: {
        _id: variant._id,
        sku: variant.sku,
        hsnCode: variant.hsnCode,
        gstRate: variant.gstRate,
        price: variant.price,
        salePrice: variant.salePrice,
        stock: variant.stock,
        minPurchaseQuantity: variant.minPurchaseQuantity ?? 1,
        maxPurchaseQuantity: variant.maxPurchaseQuantity ?? null,
        images: publicImages(variant.images),
        options: variant.options,
        product: { ...variant.product, images: publicImages(variant.product.images) },
      },
    };
  });
  const products = [
    ...new Map(
      items
        .filter((item) => item.variant)
        .map(({ variant: { product } }) => [String(product._id), product])
    ).values(),
  ];
  const destination = delivery?.includeEligibility
    ? await checkoutEligibility(delivery.address)
    : null;
  const policy = paymentEligibility(products, destination);
  const { eligibility, reasons: eligibilityReasons } = policy;
  let deliveryQuote;
  let deliveryError;
  let paymentTestShippingApplied = false;
  if (delivery && items.length && !hasUnavailableItems && eligibility[delivery.method]) {
    try {
      deliveryQuote = await shippingRates(items, delivery.address, delivery.method, destination);
      paymentTestShippingApplied = qualifiesForPaymentTestShipping({
        customerProfile,
        items,
        method: delivery.method,
        subtotalPaise,
      });
      if (paymentTestShippingApplied) {
        normalizeShippingAddress(delivery.address);
        const selected = {
          ...deliveryQuote.options[0],
          carrierChargePaise: deliveryQuote.options[0].chargePaise,
          chargePaise: 0,
        };
        deliveryQuote = {
          ...deliveryQuote,
          options: [selected, ...deliveryQuote.options.slice(1)],
        };
        logger.info("checkout.shipping_exemption_applied", { shippingMode: deliveryQuote.mode });
      } else if (
        products.length &&
        products.every((product) => product.shippingPolicy === "free")
      ) {
        deliveryQuote = applyFreeShipping(deliveryQuote, delivery.method);
      }
    } catch (error) {
      if (
        !delivery.includeEligibility ||
        ![
          "NO_ELIGIBLE_COURIER",
          "INVALID_PARCEL",
          "PARCEL_LIMIT_EXCEEDED",
          "SHIPPING_MEASUREMENTS_REQUIRED",
        ].includes(error.code)
      )
        throw error;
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
        ...(paymentTestShippingApplied ? ["payment-test-shipping"] : []),
        ...(delivery ? [delivery.address, delivery.method] : []),
        ...(deliveryQuote
          ? [
              deliveryQuote.mode,
              deliveryQuote.options[0].courier,
              deliveryQuote.options[0].service,
              deliveryQuote.parcel,
              ...(deliveryQuote.options[0].carrierChargePaise != null
                ? [deliveryQuote.options[0].carrierChargePaise]
                : []),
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
    ...(paymentTestShippingApplied && { paymentTestShippingApplied }),
    eligibility,
    eligibilityReasons,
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
        items.length > 0 &&
        !hasUnavailableItems &&
        hasSafeTotal &&
        (eligibility.prepaid || eligibility.cod) &&
        (!delivery || Boolean(deliveryQuote)),
    },
  };
}

async function customerCartItems(profile) {
  const cart = await Cart.findOne({ customer: profile._id }).select("items").lean();
  return cart?.items ?? [];
}

export async function priceCustomerCart(profile, delivery) {
  return priceCart(await customerCartItems(profile), delivery, profile);
}

export async function customerCartRates(profile, address, method) {
  const items = await customerCartItems(profile);
  const quote = await priceCart(items, { address, method }, profile);
  assertPaymentMethod({ reasons: quote.eligibilityReasons }, method);
  if (!quote.delivery)
    throw new ApiError(422, "Cart contains items unavailable for delivery", "CART_UNAVAILABLE");
  return quote.delivery;
}
