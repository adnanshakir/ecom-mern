import mongoose from "mongoose";
import Order from "../../models/customer/order.model.js";
import CustomerProfile from "../../models/customer/customer.model.js";
import ApiError from "../../utils/apiError.js";
import Shipment from "../../models/shipment.model.js";
import { config } from "../../config/config.js";
import { selectedPickup, shipmentView } from "../../services/shipping.js";
import { withShipment } from "../../services/shipmentLifecycle.js";
import { withOrderImages } from "../../services/orderImages.js";
import {
  cancellationResponseStatus,
  canRequestOrderCancellation,
  cancelOrder,
  checkOrderRefund,
} from "../../services/orderCancellation.js";
import { cancellationRefundStatus } from "../../services/orderRefund.js";

import { customerView } from "../../services/customerIdentity.js";

const STATUSES = ["placed", "packed", "shipped", "out_for_delivery", "delivered", "cancelled"];

const findCustomerUsersByAuthIds = async (authIds) => {
  if (!authIds.length) return [];
  const objectIds = authIds
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  return mongoose.connection.db
    .collection("customerUser")
    .find({
      $or: [{ id: { $in: authIds } }, { _id: { $in: [...authIds, ...objectIds] } }],
    })
    .project({ id: 1, name: 1, email: 1, phoneNumber: 1, phoneNumberVerified: 1 })
    .toArray();
};

const customerDetails = async (orders) => {
  const profiles = orders.map((order) => order.customer).filter(Boolean);
  const authIds = [
    ...new Set(
      profiles
        .map((profile) => profile.authUserId)
        .filter(Boolean)
        .map(String)
    ),
  ];
  const users = await findCustomerUsersByAuthIds(authIds);

  const byAuthId = new Map();
  for (const user of users) {
    if (user.id !== undefined && user.id !== null) {
      byAuthId.set(String(user.id), user);
    }
    if (user._id !== undefined && user._id !== null) {
      byAuthId.set(String(user._id), user);
    }
  }

  return orders.map((order) => {
    const profile = order.customer;
    const user = byAuthId.get(String(profile?.authUserId || ""));
    const identity = profile && customerView(user, profile);
    const value = order.toObject ? order.toObject() : order;
    return {
      ...value,
      customer: profile
        ? {
            ...profile.toObject(),
            ...(profile.contactEmail && { contactEmail: identity.email }),
            name: identity.name,
            email: identity.email,
            phone: identity.phoneNumber,
          }
        : null,
    };
  });
};

const baseQuery = () => ({ "payment.status": "paid" });
const confirmedCodQuery = { codConfirmedAt: { $type: "date" } };
const placedOrderQuery = { $or: [baseQuery(), confirmedCodQuery] };
const unbookedOrder = {
  shippingBookingActive: { $ne: true },
  shippingCancellationRequested: { $ne: true },
  stockRestored: { $ne: true },
  fulfillmentRecoveryNeeded: { $ne: true },
  "payment.refundStatus": { $in: ["none", null] },
};

function legacyFulfillmentTargets(order, shipment) {
  if (
    shipment ||
    order.payment?.method === "cod" ||
    order.payment?.status !== "paid" ||
    order.shippingBookingActive ||
    order.shippingCancellationRequested ||
    order.stockRestored ||
    order.fulfillmentRecoveryNeeded ||
    !["none", null, undefined].includes(order.payment.refundStatus)
  ) {
    return [];
  }
  if (order.orderStatus === "shipped") return ["delivered"];
  if (!order.shippingMode && ["placed", "packed"].includes(order.orderStatus))
    return ["shipped", "delivered"];
  return [];
}

async function updateLegacyFulfillment(id, targetStatus) {
  return mongoose.connection.transaction(async (session) => {
    const existing = await Order.findById(id).session(session);
    const shipment = await Shipment.exists({ _id: id }).session(session);
    if (!existing || !legacyFulfillmentTargets(existing, shipment).includes(targetStatus))
      throw new ApiError(409, "Fulfilment status is managed by the shipment lifecycle");
    // Booking also updates the order in a transaction, so it cannot race a legacy transition.
    const order = await Order.findOneAndUpdate(
      { _id: id, ...baseQuery(), ...unbookedOrder, orderStatus: existing.orderStatus },
      { $set: { orderStatus: targetStatus } },
      { session, returnDocument: "after", runValidators: true }
    );
    if (!order) throw new ApiError(409, "The order changed. Refresh and try again.");
    return order;
  });
}

export const getAdminOrders = async (req, res, next) => {
  try {
    const { page = 1, limit = 10, status, paymentStatus, search } = req.query;
    const filter = paymentStatus
      ? { "payment.status": paymentStatus }
      : {
          $and: [
            { $or: [{ "payment.status": { $in: ["paid", "refund_pending"] } }, confirmedCodQuery] },
          ],
        };
    if (status) filter.orderStatus = status;
    const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 100);
    if (search) {
      const regex = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const matchedUsers = await mongoose.connection.db
        .collection("customerUser")
        .find({ $or: [{ name: regex }, { email: regex }, { phoneNumber: regex }] })
        .project({ id: 1, _id: 1 })
        .toArray();
      const matchingProfiles = await CustomerProfile.find({
        $or: [
          {
            authUserId: {
              $in: matchedUsers.flatMap((user) => [user.id, String(user._id)].filter(Boolean)),
            },
          },
          { contactEmail: regex },
          { fullName: regex },
        ],
      }).select("_id");
      filter.$or = [
        { orderNumber: regex },
        { customer: { $in: matchingProfiles.map((profile) => profile._id) } },
      ];
    }
    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate("customer")
        .sort({ createdAt: -1 })
        .skip((Number(page) - 1) * safeLimit)
        .limit(safeLimit),
      Order.countDocuments(filter),
    ]);
    const [enriched, shipments] = await Promise.all([
      customerDetails(orders),
      Shipment.find({ _id: { $in: orders.map((order) => order._id) }, mode: config.shipping.mode })
        .select("status resolutionStatus codCollection.status cancellationConflict")
        .lean(),
    ]);
    const byId = new Map(shipments.map((shipment) => [String(shipment._id), shipment]));
    res.json({
      success: true,
      data: enriched.map((order) => withShipment(order, byId.get(String(order._id)))),
      pagination: { total, page: Number(page), pages: Math.ceil(total / safeLimit) },
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminOrderStats = async (req, res, next) => {
  try {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const [newCount, today] = await Promise.all([
      Order.countDocuments({ ...placedOrderQuery, orderStatus: "placed", adminSeen: false }),
      Order.find({
        ...baseQuery(),
        $or: [
          { "payment.paidAt": { $gte: start } },
          { "payment.paidAt": null, createdAt: { $gte: start } },
        ],
      }).select("total"),
    ]);
    const pendingCount = await Order.countDocuments({
      ...placedOrderQuery,
      orderStatus: { $in: ["placed", "packed", "shipped", "out_for_delivery"] },
    });
    res.json({
      success: true,
      data: {
        newCount,
        todayCount: today.length,
        todayRevenue: today.reduce((sum, order) => sum + order.total, 0),
        pendingCount,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminOrder = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id))
      throw new ApiError(400, "Invalid order id");
    const order = await Order.findOne({ _id: req.params.id }).populate("customer");
    if (!order) throw new ApiError(404, "Order not found");
    const allowed = ["admin", "super_admin"].includes(req.user.role);
    const [customers, existingShipment] = await Promise.all([
      customerDetails([order]),
      Shipment.findById(order._id).lean(),
    ]);
    const shipment = existingShipment?.mode === config.shipping.mode ? existingShipment : null;
    const [[enriched], pickupLocation] = await Promise.all([
      withOrderImages(customers),
      allowed ? selectedPickup(shipment) : null,
    ]);
    res.json({
      success: true,
      data: {
        ...withShipment(enriched, shipment),
        postDeliveryReturnsEnabled: config.returns.enabled,
        cancellationEligible: canRequestOrderCancellation(order, shipment),
        cancellationRefundStatus: cancellationRefundStatus(order),
        legacyFulfillmentTargets: legacyFulfillmentTargets(order, existingShipment),
        shipment: shipment
          ? {
              ...shipmentView(shipment, false, allowed),
              ...(allowed && {
                package: shipment.package,
                bookingReference: shipment.bookingReference || order.orderNumber,
                previousBookings: shipment.previousBookings?.map((booking) => ({
                  awb: booking.awb,
                  courier: booking.courier,
                  bookedAt: booking.bookedAt,
                  cancelledAt: booking.cancelledAt,
                  history: booking.history,
                })),
              }),
            }
          : null,
        shipmentSetup: {
          pickupId: config.shipping.pickupId || "mock-pickup",
          pickupLocation,
          mode: config.shipping.mode,
          rebookEnabled: config.shipping.rebookEnabled,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const updateAdminOrderStatus = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id))
      throw new ApiError(400, "Invalid order id");
    if (!STATUSES.includes(req.body.orderStatus)) throw new ApiError(400, "Invalid order status");

    if (req.body.orderStatus === "cancelled")
      return sendCancellation(res, await cancelOrder(req.params.id, req.user.id));
    const targetStatus = req.body.orderStatus;
    if (["shipped", "delivered"].includes(targetStatus)) {
      const order = await updateLegacyFulfillment(req.params.id, targetStatus);
      return res.json({ success: true, data: order });
    }
    if (targetStatus !== "packed")
      throw new ApiError(409, "Fulfilment status is managed by the shipment lifecycle");
    const order = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        "payment.method": { $ne: "cod" },
        ...baseQuery(),
        orderStatus: { $in: ["placed", "packed"] },
        shippingBookingActive: { $ne: true },
        shippingCancellationRequested: { $ne: true },
        "payment.refundStatus": { $in: ["none", null] },
      },
      { $set: { orderStatus: targetStatus } },
      { returnDocument: "after", runValidators: true }
    );
    if (!order) throw new ApiError(409, "Only eligible unbooked orders can be marked packed");

    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
};

function sendCancellation(res, order) {
  return res.status(cancellationResponseStatus(order)).json({ success: true, data: order });
}

export const cancelAdminOrder = async (req, res) =>
  sendCancellation(res, await cancelOrder(req.params.id, req.user.id));

export const checkAdminRefund = async (req, res) =>
  sendCancellation(res, await checkOrderRefund(req.params.id));

export const retryAdminRefund = async (req, res) =>
  sendCancellation(res, await checkOrderRefund(req.params.id, { retry: true }));

export const markAdminOrderSeen = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id))
      throw new ApiError(400, "Invalid order id");
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id },
      { $set: { adminSeen: true } },
      { returnDocument: "after" }
    );
    if (!order) throw new ApiError(404, "Order not found");
    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
};
