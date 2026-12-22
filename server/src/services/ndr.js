import mongoose from "mongoose";
import Ndr from "../models/ndr.model.js";
import Shipment from "../models/shipment.model.js";
import Order from "../models/customer/order.model.js";
import Remittance from "../models/remittance.model.js";
import { config } from "../config/config.js";
import ApiError from "../utils/apiError.js";
import { adjustStock } from "../utils/inventory.js";
import { provider } from "./shippingQuotes.js";
import { notifyShippingCustomer } from "./shippingNotifications.js";

const conflict = (message) => new ApiError(409, message);
const scope = { mode: config.shipping.mode, provider: config.shipping.provider };
const pageSize = 25;
const needsReview = () => ({
  $or: [
    { cancellationConflict: { $type: "string" }, status: { $ne: "return_received" } },
    { cancellationPending: true },
    { resolutionStatus: { $in: ["action_failed", "uncertain"] } },
    {
      resolutionStatus: { $in: ["reattempt_requested", "rto_requested"] },
      resolutionRequestedAt: { $lte: new Date(Date.now() - config.shipping.timeoutMs - 30000) },
    },
  ],
});

export async function shippingAlerts() {
  const [open, receipt, review, remittances] = await Promise.all([
    Ndr.countDocuments({ ...scope, status: "open" }),
    Shipment.countDocuments({ ...scope, status: "rto_delivered" }),
    Shipment.countDocuments({ ...scope, ...needsReview() }),
    Remittance.countDocuments({
      ...scope,
      type: "detail",
      "reconciliation.status": { $in: ["disputed", "partially_reconciled"] },
      "reconciliation.review": null,
    }),
  ]);
  return { deliveryExceptions: open + receipt + review, remittances };
}

export async function ndrHistory(order) {
  return Ndr.find({ ...scope, order })
    .sort({ failedAt: -1, _id: -1 })
    .limit(100)
    .lean();
}

export async function listNdr({ page, status }) {
  const shipmentStatus = {
    rto_in_progress: { status: { $in: ["rto_initiated", "rto_in_transit"] } },
    awaiting_receipt: { status: "rto_delivered" },
  }[status];
  if (shipmentStatus) {
    const filter = { ...scope, ...shipmentStatus };
    const records = await Shipment.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize + 1)
      .select("awb status updatedAt")
      .lean();
    return {
      records: records.slice(0, pageSize).map((row) => ({ ...row, order: row._id })),
      hasMore: records.length > pageSize,
    };
  }
  if (status === "review") {
    const records = await Shipment.find({
      ...scope,
      ...needsReview(),
    })
      .sort({ updatedAt: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize + 1)
      .select("awb status updatedAt cancellationConflict cancellationPending resolutionStatus")
      .lean();
    return {
      records: records.slice(0, pageSize).map((row) => ({ ...row, order: row._id })),
      hasMore: records.length > pageSize,
    };
  }
  const actionStates = {
    reattempt_requested: ["reattempt_requested", "reattempt_accepted"],
    rto_requested: ["rto_requested", "rto_accepted"],
  };
  const filter = { ...scope, ...(status && { status: { $in: actionStates[status] || [status] } }) };
  const records = await Ndr.find(filter)
    .sort({ failedAt: -1, _id: -1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize + 1)
    .select("order awb status failedAt attempt reason")
    .lean();
  return { records: records.slice(0, pageSize), hasMore: records.length > pageSize };
}

export async function requestNdrAction(orderId, kind, input, admin) {
  const { shipment, ndr } = await mongoose.connection.transaction(async (session) => {
    const shipment = await Shipment.findOne({ ...scope, _id: orderId }).session(session);
    if (
      shipment?.status !== "delivery_failed" ||
      !shipment.awb ||
      !shipment.activeNdr ||
      shipment.cancellationPending
    )
      throw conflict("An active unsuccessful delivery is required");
    const ndr = await Ndr.findOne({
      ...scope,
      _id: shipment.activeNdr,
      awb: shipment.awb,
      bookingReference: shipment.bookingReference,
    }).session(session);
    const fallback =
      kind === "rto" && ndr?.status === "action_failed" && ndr.action.kind === "reattempt";
    if (ndr?.status !== "open" && !fallback)
      throw conflict("A resolution has already been requested for this attempt");
    if (fallback) ndr.previousAction = ndr.action.toObject();
    ndr.status = kind + "_requested";
    ndr.action = { kind, admin, input, requestedAt: new Date(), outcome: "pending" };
    shipment.resolutionStatus = ndr.status;
    shipment.resolutionRequestedAt = ndr.action.requestedAt;
    await ndr.save({ session });
    await shipment.save({ session });
    return { shipment, ndr };
  });

  let outcome;
  let providerError;
  let acknowledgement;
  try {
    const result =
      kind === "reattempt"
        ? await provider.requestReattempt(shipment, input)
        : await provider.requestRto(shipment, input);
    outcome = result.accepted ? "accepted" : "uncertain";
    acknowledgement = result.acknowledgement;
  } catch (error) {
    providerError = error;
    outcome = error.code === "MOCK_REJECTED" ? "action_failed" : "uncertain";
  }

  const status = outcome === "accepted" ? kind + "_accepted" : outcome;
  const currentAction = await mongoose.connection.transaction(async (session) => {
    const current = await Ndr.findById(ndr._id).session(session);
    if (!current || current.action.kind !== kind) return current;
    current.action.set({ completedAt: new Date(), outcome, acknowledgement });
    if (current.status !== "resolved") current.status = status;
    await current.save({ session });
    if (current.status !== "resolved") {
      await Shipment.updateOne(
        { ...scope, _id: orderId, activeNdr: ndr._id, status: "delivery_failed" },
        {
          $set: {
            resolutionStatus: status,
            ...(status === "reattempt_accepted" && { reattemptDate: input.reattemptDate }),
          },
          $inc: { __v: 1 },
        },
        { session }
      );
    }
    return current;
  });
  if (providerError) throw providerError;
  if (status === "reattempt_accepted" && currentAction.status !== "resolved")
    notifyShippingCustomer(await Order.findById(orderId), "reattempt_confirmed");
  return currentAction;
}

export async function receiveReturn(orderId, { items, notes }, admin) {
  const { shipment, order, received } = await mongoose.connection.transaction(async (session) => {
    const shipment = await Shipment.findOne({ ...scope, _id: orderId }).session(session);
    if (shipment?.status === "return_received" && shipment.returnReceipt) return { shipment };
    if (shipment?.status !== "rto_delivered")
      throw conflict("Carrier return delivery must be confirmed first");
    const order = await Order.findById(orderId).session(session);
    if (
      !order?.stockDeducted ||
      order.stockRestored ||
      items.length !== order.items.length ||
      new Set(items.map((item) => item.index)).size !== items.length
    )
      throw conflict("Inspect every item against the original stock deduction");
    const inspected = items.map((item) => {
      const original = order.items[item.index];
      if (
        !original ||
        item.received + item.missing !== original.quantity ||
        item.restockable + item.damaged !== item.received
      )
        throw new ApiError(
          400,
          "Received and missing units must match the shipment quantity for every item"
        );
      return { ...item, variantId: original.variantId, name: original.name };
    });
    for (const item of inspected) {
      if (!item.restockable) continue;
      await adjustStock({
        variantId: item.variantId,
        quantity: item.restockable,
        type: "return",
        orderId,
        userId: admin,
        reason: "Warehouse inspected carrier return",
        session,
      });
    }
    order.stockRestored = inspected.every((item) => item.damaged === 0 && item.missing === 0);
    if (order.shippingCancellationRequested) order.shippingCancellationRequested = undefined;
    await order.save({ session });
    shipment.status = "return_received";
    const at = new Date();
    shipment.history.push({
      status: "return_received",
      providerStatus: "return_received",
      at: at.toISOString(),
    });
    shipment.returnReceipt = { items: inspected, notes, admin, at };
    if (order.payment.method === "cod") {
      const status = ["collected", "disputed"].includes(shipment.codCollection?.status)
        ? "disputed"
        : "not_applicable";
      shipment.codCollection = { ...shipment.codCollection, status };
    }
    await shipment.save({ session });
    return { shipment, order, received: true };
  });
  if (received) notifyShippingCustomer(order, "return_received");
  return shipment.returnReceipt;
}
