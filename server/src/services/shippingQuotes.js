import ApiError from "../utils/apiError.js";
import { config } from "../config/config.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { mockProvider } from "../providers/shipping/mock.js";
import { ithinkProvider } from "../providers/shipping/ithink.js";
import { assertDomesticAddress } from "../utils/shippingAddress.js";
import { assertParcel, PARCEL_LIMITS, shippingReadiness } from "./catalogShipping.js";

export const provider =
  config.shipping.mode === "mock" ? mockProvider : ithinkProvider(config.shipping);
export async function packageItems(items) {
  if (!items.length || items.length > PARCEL_LIMITS.lines)
    throw new ApiError(422, "A parcel requires 1 to 40 product lines");
  const variants = await ProductVariant.find({ _id: { $in: items.map((i) => i.variantId) } })
    .select("weight dimensionsCm price sku product")
    .populate("product", "shippingDefaults")
    .lean();
  const byId = new Map(variants.map((v) => [String(v._id), v]));
  let length = 0,
    width = 0,
    height = 0,
    weight = 0,
    mrp = 0,
    sample = false;
  for (const item of items) {
    const v = byId.get(String(item.variantId));
    if (!v || !Number.isSafeInteger(item.quantity) || item.quantity < 1)
      throw new ApiError(422, "Invalid parcel item");
    const readiness = shippingReadiness(v, v.product);
    let { weightKg: kg, dimensions: dims } = readiness;
    if (!readiness.ready) {
      if (
        config.shipping.mode !== "mock" ||
        readiness.reasons.includes("INVALID_WEIGHT") ||
        readiness.reasons.includes("INVALID_DIMENSIONS")
      ) {
        const error = new ApiError(
          422,
          "An item is missing valid packed measurements",
          "SHIPPING_MEASUREMENTS_REQUIRED"
        );
        error.fields = { [String(v._id)]: readiness.reasons };
        throw error;
      }
      if (readiness.reasons.includes("MISSING_WEIGHT")) kg = 0.2;
      if (readiness.reasons.includes("MISSING_DIMENSIONS"))
        dims = { length: 10, width: 8, height: 2 };
      sample = true;
    }
    weight += kg * item.quantity;
    // Rotate footprints in the horizontal plane, keeping each item's packed height vertical.
    length = Math.max(length, dims.length, dims.width);
    width = Math.max(width, Math.min(dims.length, dims.width));
    height += dims.height * item.quantity;
    mrp += Math.round(v.price * 100) * item.quantity;
  }
  if (!Number.isSafeInteger(mrp) || mrp < 0)
    throw new ApiError(422, "Invalid parcel merchandise value");
  const pad = config.shipping.paddingCm;
  const parcel = {
    lengthCm: Math.ceil(length + pad),
    widthCm: Math.ceil(width + pad),
    heightCm: Math.ceil(height + pad),
    weightKg: Math.max(1, Math.ceil(Number((weight * 1000).toFixed(9)))) / 1000,
    sample,
  };
  assertParcel(parcel, items.length, { allowSamples: config.shipping.mode === "mock" });
  return { parcel, mrp: mrp / 100 };
}

export async function checkoutEligibility(address) {
  assertDomesticAddress(address);
  const { prepaid, cod } = await provider.checkServiceability(address.postalCode.trim());
  return { prepaid: Boolean(prepaid), cod: Boolean(cod) };
}

export async function shippingRates(items, address, method, eligibility) {
  assertDomesticAddress(address);
  const pincode = address.postalCode.trim();
  const availability = eligibility ?? (await provider.checkServiceability(pincode));
  if (!availability[method])
    throw new ApiError(
      422,
      "Delivery is unavailable for the selected payment method",
      "DELIVERY_UNAVAILABLE"
    );
  const { parcel, mrp } = await packageItems(items);
  const options = await provider.getShippingRates({ parcel, pincode, method, mrp });
  if (options.some(({ chargePaise }) => !Number.isSafeInteger(chargePaise) || chargePaise < 0))
    throw new ApiError(502, "Invalid shipping rate");
  options.sort((a, b) => a.chargePaise - b.chargePaise || a.courier.localeCompare(b.courier));
  if (!options.length)
    throw new ApiError(422, "No eligible courier for this parcel", "NO_ELIGIBLE_COURIER");
  return { mode: config.shipping.mode, parcel, options };
}
