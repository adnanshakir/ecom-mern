import { randomUUID } from "node:crypto";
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
const scope = {
  mode: config.shipping.mode,
  provider: config.shipping.provider,
};
const pageSize = 25;
const pendingStatuses = ["reattempt_requested", "rto_requested", "uncertain"];
const settlingMs = Math.max(config.shipping.timeoutMs * 2, 60_000);
const needsReview = () => ({
  $or: [
    {
      cancellationConflict: { $type: "string" },
      status: { $ne: "return_received" },
    },
    { cancellationPending: true },
    { resolutionStatus: { $in: ["action_failed", "uncertain"] } },
    {
      resolutionStatus: { $in: ["reattempt_requested", "rto_requested"] },
      resolutionRequestedAt: { $lte: new Date(Date.now() - settlingMs) },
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
      superseded: { $ne: true },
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
  const filter = {
    ...scope,
    ...(status && { status: { $in: actionStates[status] || [status] } }),
  };
  const records = await Ndr.find(filter)
    .sort({ failedAt: -1, _id: -1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize + 1)
    .select("order awb status failedAt attempt reason")
    .lean();
  return {
    records: records.slice(0, pageSize),
    hasMore: records.length > pageSize,
  };
}

async function activeAttempt(orderId, attemptId, session) {
  const shipment = await Shipment.findOne({
    ...scope,
    _id: orderId,
    activeNdr: attemptId,
    status: "delivery_failed",
    cancellationPending: { $ne: true },
  }).session(session);
  const ndr =
    shipment?.awb &&
    (await Ndr.findOne({
      ...scope,
      _id: attemptId,
      order: orderId,
      awb: shipment.awb,
      bookingReference: shipment.bookingReference ?? null,
    }).session(session));
  if (!ndr) throw conflict("Delivery attempt changed. Review the current attempt.");
  return { shipment, ndr };
}

export async function requestNdrAction(orderId, kind, { attemptId, ...input }, admin) {
  const claimId = randomUUID();
  const { shipment, ndr } = await mongoose.connection.transaction(async (session) => {
    const { shipment, ndr } = await activeAttempt(orderId, attemptId, session);
    const fallback =
      kind === "rto" && ndr?.status === "action_failed" && ndr.action.kind === "reattempt";
    if (ndr?.status !== "open" && !fallback)
      throw conflict("A resolution has already been requested for this attempt");
    if (ndr.action.kind) ndr.priorActions.push(ndr.action.toObject());
    ndr.status = kind + "_requested";
    ndr.action = {
      claimId,
      kind,
      admin,
      input,
      requestedAt: new Date(),
      outcome: "pending",
    };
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
    outcome = ["MOCK_REJECTED", "NDR_REJECTED"].includes(error.code)
      ? "action_failed"
      : "uncertain";
  }

  const status = outcome === "accepted" ? kind + "_accepted" : outcome;
  const currentAction = await mongoose.connection.transaction(async (session) => {
    const current = await Ndr.findOne({
      _id: ndr._id,
      "action.claimId": claimId,
      "action.outcome": "pending",
    }).session(session);
    if (!current) return null;
    current.set({
      "action.completedAt": new Date(),
      "action.outcome": outcome,
      "action.acknowledgement": acknowledgement,
    });
    if (current.status !== "resolved") current.status = status;
    await current.save({ session });
    if (current.status !== "resolved") {
      await Shipment.updateOne(
        {
          ...scope,
          _id: orderId,
          activeNdr: ndr._id,
          status: "delivery_failed",
        },
        {
          $set: {
            resolutionStatus: status,
            ...(status === "reattempt_accepted" && {
              reattemptDate: input.reattemptDate,
            }),
          },
          $inc: { __v: 1 },
        },
        { session },
      );
    }
    return current;
  });
  if (providerError) throw providerError;
  if (!currentAction) throw conflict("Carrier action claim changed. Review the current attempt.");
  if (status === "reattempt_accepted" && currentAction.status !== "resolved")
    notifyShippingCustomer(await Order.findById(orderId), "reattempt_confirmed");
  return currentAction;
}

export async function reconcileNdrAction(
  orderId,
  { attemptId, claimId, requestedAt, outcome, note },
  admin,
) {
  const result = await mongoose.connection.transaction(async (session) => {
    const { shipment, ndr } = await activeAttempt(orderId, attemptId, session);
    const action = ndr.action;
    if (
      !pendingStatuses.includes(ndr.status) ||
      !["pending", "uncertain"].includes(action.outcome) ||
      (action.claimId ?? null) !== claimId ||
      action.requestedAt?.toISOString() !== requestedAt ||
      Date.now() - action.requestedAt.getTime() < settlingMs
    )
      throw conflict(
        "No settled carrier request matches this action. Refresh and verify with the carrier.",
      );
    const accepted = outcome === "accepted";
    ndr.set({
      "action.outcome": outcome,
      "action.completedAt": new Date(),
      "action.verification": { admin, note, at: new Date() },
    });
    ndr.status = accepted ? action.kind + "_accepted" : "open";
    shipment.resolutionStatus = accepted ? ndr.status : undefined;
    shipment.resolutionRequestedAt = accepted ? action.requestedAt : undefined;
    shipment.reattemptDate =
      accepted && action.kind === "reattempt" ? action.input?.reattemptDate : undefined;
    await ndr.save({ session });
    await shipment.save({ session });
    return ndr;
  });
  if (result.status === "reattempt_accepted")
    notifyShippingCustomer(await Order.findById(orderId), "reattempt_confirmed");
  return result;
}

export async function receiveReturn(orderId, { items, notes }, admin) {
  const { shipment, order, received } = await mongoose.connection.transaction(async (session) => {
    const shipment = await Shipment.findOne({
      ...scope,
      _id: orderId,
    }).session(session);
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
          "Received and missing units must match the shipment quantity for every item",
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
