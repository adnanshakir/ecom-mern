import * as shipping from "../services/shipping.js";
import { provider, shippingRates } from "../services/shippingQuotes.js";
import { config } from "../config/config.js";
import { customerCartRates } from "../services/cartPricing.js";
import Order from "../models/customer/order.model.js";
import ApiError from "../utils/apiError.js";
import Product from "../models/admin/product.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import { paymentEligibility } from "../services/catalogPolicies.js";
const send = (res, data) => res.json({ success: true, mode: config.shipping.mode, data });
export const serviceability = async (req, res) => {
  const { pincode, productId, variantId, quantity } = req.body;
  if (!productId) return send(res, await provider.checkServiceability(pincode));
  const product = await Product.findOne({ _id: productId, status: "active" })
    .select("name paymentPolicy")
    .lean();
  if (!product) throw new ApiError(404, "Product not found");
  if (variantId) {
    const variant = await ProductVariant.findOne({
      _id: variantId,
      product: productId,
      isActive: { $ne: false },
    })
      .select("stock minPurchaseQuantity maxPurchaseQuantity")
      .lean();
    if (!variant) throw new ApiError(404, "Variant not found");
    if (
      quantity < (variant.minPurchaseQuantity ?? 1) ||
      quantity > Math.min(variant.stock, variant.maxPurchaseQuantity ?? Infinity)
    ) {
      throw new ApiError(422, "The selected quantity is unavailable");
    }
  }
  const destination = await provider.checkServiceability(pincode);
  const { eligibility, reasons } = paymentEligibility([product], destination);
  return send(res, { ...destination, ...eligibility, eligibilityReasons: reasons });
};
export const rates = async (req, res) => {
  const { orderId, addressId, paymentMethod } = req.body;
  const profile = req.customerProfile;
  if (orderId) {
    const order = await Order.findOne({ _id: orderId, customer: profile._id }).select(
      "+paymentTestShippingApplied"
    );
    if (!order) throw new ApiError(404, "Order not found");
    const method = order.payment.method === "cod" ? "cod" : "prepaid";
    if (paymentMethod && paymentMethod !== method)
      throw new ApiError(422, "Payment method differs from the order");
    if (
      order.shippingMode === config.shipping.mode &&
      order.shippingPackage &&
      order.shippingOption
    ) {
      return send(res, {
        mode: order.shippingMode,
        parcel: order.shippingPackage,
        options: [order.shippingOption],
      });
    }
    return send(
      res,
      await shippingRates(order.items, order.shippingAddress, paymentMethod || method)
    );
  }
  const address = profile.addresses.id(addressId);
  if (!address) throw new ApiError(404, "Address not found");
  return send(res, await customerCartRates(profile, address, paymentMethod || "prepaid"));
};
export const book = async (req, res) =>
  send(res.status(201), await shipping.createShipment(req.body.orderId, req.body.fault));
export const warehouses = async (req, res) => send(res, await provider.getWarehouses());
export const track = async (req, res) => {
  if (req.customerProfile) await shipping.ownedOrder(req.params.orderId, req.customerProfile._id);
  send(
    res,
    await shipping.trackShipment(req.params.orderId, { customer: Boolean(req.customerProfile) })
  );
};
export const document = (kind) => async (req, res) => {
  const doc = await shipping.shipmentDocument(req.params.orderId, kind, req.customerProfile?._id);
  if (req.query.download !== "1") return send(res, doc);
  const content = await shipping.downloadDocument(doc);
  res
    .attachment(
      kind + "-" + req.params.orderId + (doc.contentType === "application/pdf" ? ".pdf" : ".txt")
    )
    .type(doc.contentType)
    .send(content);
};
export const details = async (req, res) =>
  send(res, await shipping.inspectBooking(req.params.orderId));
export const awb = async (req, res) =>
  send(res, await shipping.inspectBooking(req.params.orderId, true));
export const cancel = async (req, res) => {
  const s = await shipping.cancelShipment(req.params.orderId);
  send(res.status(s.cancellationPending ? 202 : 200), s);
};
export const control = async (req, res) =>
  send(res, await shipping.mockControl(req.params.orderId, req.body));
