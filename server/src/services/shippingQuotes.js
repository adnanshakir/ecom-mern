import Cart from "../models/customer/cart.model.js";
import Order from "../models/customer/order.model.js";
import ApiError from "../utils/apiError.js";
import { config } from "../config/config.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { mockProvider } from "../providers/shipping/mock.js";
import { ithinkProvider } from "../providers/shipping/ithink.js";
import { assertDomesticAddress } from "../utils/shippingAddress.js";

export const provider =
  config.shipping.mode === "mock" ? mockProvider : ithinkProvider(config.shipping);
const kgPerUnit = { kg: 1, g: 0.001, lb: 0.45359237, oz: 0.028349523125 };
export async function packageItems(items) {
  if (!items.length || items.length > 40)
    throw new ApiError(422, "A parcel requires 1 to 40 product lines");
  const variants = await ProductVariant.find({ _id: { $in: items.map((i) => i.variantId) } })
    .select("weight dimensionsCm price")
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
    let kg = v.weight?.value * kgPerUnit[v.weight?.unit],
      dims = v.dimensionsCm;
    const validDims = ["length", "width", "height"].every(
      (k) => Number.isFinite(dims?.[k]) && dims[k] > 0
    );
    if (!(kg > 0) || !validDims) {
      if (config.shipping.mode !== "mock")
        throw new ApiError(422, "Variant weight and dimensions are required");
      if (!(kg > 0)) kg = 0.2;
      if (!validDims) dims = { length: 10, width: 8, height: 2 };
      sample = true;
    }
    weight += kg * item.quantity;
    length = Math.max(length, dims.length);
    width = Math.max(width, dims.width);
    height += dims.height * item.quantity;
    mrp += Math.round(v.price * 100) * item.quantity;
  }
  const pad = config.shipping.paddingCm;
  const parcel = {
    lengthCm: Math.ceil(length + pad),
    widthCm: Math.ceil(width + pad),
    heightCm: Math.ceil(height + pad),
    weightKg: Math.ceil(weight * 1000) / 1000,
    sample,
  };
  if (parcel.weightKg > 10 || Math.max(parcel.lengthCm, parcel.widthCm, parcel.heightCm) > 1000)
    throw new ApiError(422, "Parcel exceeds supported rate limits");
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

export async function customerRates(profile, { orderId, addressId, paymentMethod }) {
  if (orderId) {
    const order = await Order.findOne({ _id: orderId, customer: profile._id });
    if (!order) throw new ApiError(404, "Order not found");
    return shippingRates(
      order.items,
      order.shippingAddress,
      paymentMethod || (order.payment.method === "cod" ? "cod" : "prepaid")
    );
  }
  const address = profile.addresses.id(addressId);
  if (!address) throw new ApiError(404, "Address not found");
  const cart = await Cart.findOne({ customer: profile._id }).lean();
  return shippingRates(
    (cart?.items || []).map((i) => ({ variantId: i.variant, quantity: i.quantity })),
    address,
    paymentMethod || "prepaid"
  );
}
