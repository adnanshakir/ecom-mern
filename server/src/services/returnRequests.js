import mongoose from "mongoose";
import { config } from "../config/config.js";
import { logger } from "../config/logger.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ReturnRequest from "../models/returnRequest.model.js";
import ApiError from "../utils/apiError.js";
import { adjustStock } from "../utils/inventory.js";
import { packageItems, provider } from "./shippingQuotes.js";
import { reconcileMockReturnRefund } from "./orderRefund.js";
import { returnPolicy, returnReasons } from "./returnPolicies.js";
import { pushEnabled, pushStubEnabled, sendTemplateToCustomer } from "./notificationService.js";

const conflict = (message, code = "RETURN_CONFLICT") => new ApiError(409, message, code);
const missing = () => new ApiError(404, "Return request or order not found");
const toPaise = (value) => Math.round(value * 100);
const customerCancelable = ["requested", "under_review", "approved", "pickup_failed"];
const customerNotices = {
  approved: "post_delivery_approved",
  rejected: "post_delivery_rejected",
  pickup_scheduled: "post_delivery_pickup_scheduled",
  refunded: "post_delivery_refunded",
};
const returnActions = {
  review: ["requested"],
  approve: ["requested", "under_review"],
  reject: ["requested", "under_review"],
  cancel: customerCancelable,
  schedule_pickup: ["approved"],
  retry_pickup: ["pickup_failed"],
  cancel_pickup: ["pickup_scheduled", "pickup_failed"],
  receive: ["received_at_warehouse", "inspection_pending"],
  inspect: ["inspection_pending"],
  approve_refund: ["inspection_complete"],
  reject_refund: ["inspection_complete"],
  initiate_refund: ["refund_approved", "refund_failed"],
  complete: ["refunded", "refund_rejected"],
};

const reverseTransitions = {
  pickup_scheduled: ["pickup_failed", "picked_up", "in_transit", "received_at_warehouse"],
  pickup_failed: ["picked_up", "in_transit", "received_at_warehouse"],
  picked_up: ["in_transit", "received_at_warehouse"],
  in_transit: ["received_at_warehouse"],
};

const queues = {
  approval: ["requested", "under_review"],
  pickup: ["approved", "pickup_scheduled", "pickup_failed"],
  inspection: ["received_at_warehouse", "inspection_pending", "inspection_complete"],
  refund: ["refund_approved", "refund_pending", "refund_failed"],
};

export function assertReturnsEnabled(_req, _res, next) {
  next(config.returns.enabled ? undefined : missing());
}

async function getOrder(id, customer, session) {
  const filter = { _id: id, ...(customer && { customer }) };
  // Every submission and refund action for this order shares the same transactional lock.
  const order = session
    ? await Order.findOneAndUpdate(filter, { $inc: { postDeliveryRevision: 1 } }, { session })
    : await Order.findOne(filter);
  if (!order) throw missing();
  return order;
}

function verifiedDelivery(order, shipment) {
  const at = shipment?.deliveredAt;
  if (
    order.orderStatus !== "delivered" ||
    !order.stockDeducted ||
    order.stockRestored ||
    shipment?.status !== "delivered" ||
    shipment.mode !== config.shipping.mode ||
    !at ||
    !Number.isFinite(Number(at)) ||
    at < order.createdAt ||
    at > new Date()
  )
    return null;
  return shipment.history.some(
    ({ status, at: scanned }) => status === "delivered" && Date.parse(scanned) === Number(at)
  )
    ? at
    : null;
}

function hasCapturedPayment(order) {
  return (
    order.payment.method === "razorpay" &&
    order.payment.status === "paid" &&
    order.payment.gatewayMode === "test" &&
    Boolean(order.payment.paidAt && order.payment.razorpayPaymentId) &&
    !["pending", "processing"].includes(order.payment.refundStatus)
  );
}

async function orderEligibility(order, session = null) {
  const shipment = await Shipment.findById(order._id).session(session).lean();
  const deliveryAt = verifiedDelivery(order, shipment);
  const deadline = deliveryAt && new Date(Number(deliveryAt) + returnPolicy.windowDays * 86400_000);
  const totalPaise = order.totalPaise ?? toPaise(order.total);
  const items = order.items.map((item, index) => ({
    index,
    product: item.product,
    variantId: item.variantId,
    name: item.name,
    variant: item.variant,
    sku: item.sku,
    image: item.image,
    quantity: item.quantity,
    unitPricePaise: item.unitPricePaise ?? toPaise(item.unitPrice),
  }));
  const merchandisePaise = items.reduce(
    (sum, item) => sum + item.unitPricePaise * item.quantity,
    0
  );
  const issues = [];
  if (!config.returns.enabled)
    issues.push("Online return requests are unavailable in this environment.");
  if (!deliveryAt) issues.push("A verified delivery date is required.");
  if (deadline && deadline < new Date()) issues.push("The two-day request window has ended.");
  if (!hasCapturedPayment(order)) issues.push("The original payment is unavailable for a return.");
  if (
    !items.length ||
    items.some(
      (item) =>
        !item.product ||
        !item.variantId ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        !Number.isSafeInteger(item.unitPricePaise) ||
        item.unitPricePaise < 0
    )
  )
    issues.push("The original order items require verification.");
  const known =
    Number.isSafeInteger(merchandisePaise) &&
    Number.isSafeInteger(totalPaise) &&
    merchandisePaise >= 0 &&
    merchandisePaise <= totalPaise &&
    order.payment.currency === "INR";
  if (!known) issues.push("The original order amount requires verification.");
  if (await ReturnRequest.exists({ order: order._id, holdsUnits: true }).session(session))
    issues.push("This order already has a return request.");
  return {
    deliveryAt,
    deadline,
    items,
    issues,
    canRequest: !issues.length,
    reasons: returnReasons,
    estimatePaise: known ? merchandisePaise : null,
    totalPaise,
    pickupAddress: order.shippingAddress,
  };
}

export async function inspectEligibility(orderId, customer) {
  return orderEligibility(await getOrder(orderId, customer));
}

export async function openReturn(orderId, customer, input, admin) {
  if ((input.type && input.type !== "return") || input.itemIndex != null || input.quantity != null)
    throw new ApiError(400, "Only full-order returns are supported");
  return mongoose.connection.transaction(async (session) => {
    const order = await getOrder(orderId, customer, session);
    const prior = await ReturnRequest.findOne({ order: orderId, submissionKey: input.key })
      .session(session)
      .select("+evidence");
    const description = input.description ?? "";
    const evidence = input.evidence ?? [];
    if (prior) {
      if (
        prior.scope !== "order" ||
        prior.reason !== input.reason ||
        prior.description !== description ||
        JSON.stringify(prior.evidence) !== JSON.stringify(evidence)
      )
        throw conflict("This submission key already belongs to a different request");
      return prior;
    }
    const details = await orderEligibility(order, session);
    if (!details.canRequest) throw conflict(details.issues[0], "RETURN_INELIGIBLE");
    if (!returnReasons.includes(input.reason)) throw new ApiError(400, "Select a return reason");

    const id = new mongoose.Types.ObjectId();
    const [entry] = await ReturnRequest.create(
      [
        {
          _id: id,
          number: "RET-" + id.toString().toUpperCase(),
          order: order._id,
          orderNumber: order.orderNumber,
          customer: order.customer,
          customerSearch: [order.shippingAddress.fullName, order.shippingAddress.phone].filter(
            Boolean
          ),
          scope: "order",
          items: details.items.map((item) => ({ ...item, received: 0, inspected: 0, sellable: 0 })),
          quantity: details.items.reduce((sum, item) => sum + item.quantity, 0),
          type: "return",
          reason: input.reason,
          description,
          evidence,
          pickupAddress: order.shippingAddress.toObject(),
          deliveryAt: details.deliveryAt,
          eligibility: { policy: returnPolicy, deadline: details.deadline },
          pricing: {
            totalPaise: details.totalPaise,
            merchandisePaise: details.estimatePaise,
            currency: "INR",
          },
          status: "requested",
          submissionKey: input.key,
          audit: [
            {
              status: "requested",
              action: "submit",
              reason: input.reason,
              actor: admin ?? String(order.customer),
              actorType: admin ? "admin" : "customer",
              at: new Date(),
            },
          ],
        },
      ],
      { session }
    );
    return entry;
  });
}

function allowed(entry, action) {
  if (
    !config.returns.enabled ||
    entry.scope !== "order" ||
    !returnActions[action]?.includes(entry.status)
  )
    return false;
  return (
    action !== "cancel" ||
    !entry.reverse ||
    ["cancelled", "pickup_failed"].includes(entry.reverse.status)
  );
}

export function returnView(entry, admin = false) {
  const data = entry.toObject?.() ?? entry;
  const items =
    data.scope === "order"
      ? data.items
      : data.item
        ? [{ ...data.item, quantity: data.quantity, index: data.itemIndex }]
        : [];
  if (admin)
    return {
      ...data,
      items,
      mockActions: config.returns.enabled && data.scope === "order",
      actions: Object.keys(returnActions).filter((action) => allowed(data, action)),
      reverseEvents:
        config.returns.enabled && data.scope === "order"
          ? (reverseTransitions[data.status] ?? [])
          : [],
    };
  return {
    _id: data._id,
    number: data.number,
    order: data.order,
    items: items.map(({ name, variant, sku, image, quantity }) => ({
      name,
      variant,
      sku,
      image,
      quantity,
    })),
    quantity: data.quantity,
    type: data.type,
    reason: data.reason,
    description: data.description,
    status: data.status,
    deadline: data.eligibility?.deadline,
    reverse: data.reverse && {
      awb: data.reverse.awb,
      courier: data.reverse.courier,
      status: data.reverse.status,
    },
    replacement: data.replacement && {
      awb: data.replacement.awb,
      courier: data.replacement.courier,
      status: data.replacement.status,
    },
    refund: data.refund && { status: data.refund.status, amountPaise: data.refund.amountPaise },
    timeline: data.audit
      .filter(({ action }) => action !== "note")
      .map(({ status, action, at, reason }) => ({
        status,
        at,
        reason: ["reject", "reject_refund"].includes(action) ? reason : undefined,
      })),
    canCancel: allowed(data, "cancel"),
  };
}

async function reserveRefund(entry, order, session) {
  if (!hasCapturedPayment(order))
    throw conflict("Verify the original payment before issuing a refund");
  const prior = await ReturnRequest.find({
    _id: { $ne: entry._id },
    order: order._id,
    "refund.amountPaise": { $exists: true },
  })
    .select("refund.amountPaise")
    .session(session)
    .lean();
  const used =
    (order.payment.refundAmountPaise ?? 0) +
    prior.reduce((sum, row) => sum + row.refund.amountPaise, 0);
  const { merchandisePaise, totalPaise } = entry.pricing;
  if (
    !Number.isSafeInteger(used) ||
    used < 0 ||
    !Number.isSafeInteger(merchandisePaise) ||
    merchandisePaise < 0 ||
    merchandisePaise > totalPaise - used
  )
    throw conflict("The remaining payment balance is too low", "RETURN_REFUND_BALANCE");
  return merchandisePaise;
}

function recordEvent(entry, input) {
  if (input.action === "refund_event") {
    const refund = entry.refund;
    if (
      entry.status !== "refund_pending" ||
      input.reference !== refund?.id ||
      input.occurredAt < new Date(refund.startedAt) ||
      (refund.lastEventAt && input.occurredAt < new Date(refund.lastEventAt))
    )
      return false;
    const status = reconcileMockReturnRefund(
      {
        id: input.reference,
        payment_id: input.paymentId,
        amount: input.amountPaise,
        status: input.outcome,
      },
      refund
    );
    entry.refund = { ...refund, status, lastEventAt: input.occurredAt };
    entry.status = status === "processed" ? "refunded" : "refund_failed";
    return true;
  }
  const leg = entry.reverse;
  if (
    !leg?.awb ||
    leg.awb !== input.reference ||
    input.occurredAt < new Date(leg.bookedAt) ||
    (leg.lastEventAt && input.occurredAt < new Date(leg.lastEventAt)) ||
    !reverseTransitions[entry.status]?.includes(input.outcome)
  )
    return false;
  entry.reverse = { ...leg, status: input.outcome, lastEventAt: input.occurredAt };
  entry.status = input.outcome;
  return true;
}

async function cancelPickup(entry) {
  const result = await provider.cancelShipment(entry.reverse);
  if (!result.confirmed) throw conflict("Pickup cancellation is unconfirmed");
  entry.reverse = { ...entry.reverse, status: "cancelled" };
}

async function inspect(entry, input, actor, session) {
  const line = entry.items[input.itemIndex];
  if (!line) throw conflict("Select an order item");
  const missing = line.inspected - (line.receivedInspected ?? 0);
  if (
    line.inspected + input.quantity > line.quantity ||
    (input.condition === "missing"
      ? line.received + missing + input.quantity > line.quantity
      : (line.receivedInspected ?? 0) + input.quantity > line.received)
  )
    throw conflict("Inspection exceeds the available quantity");

  if (input.condition === "sellable") {
    await adjustStock({
      variantId: line.variantId,
      type: "return",
      quantity: input.quantity,
      userId: actor,
      orderId: entry.order,
      reference: entry.number,
      reason: "Post-delivery return inspection",
      session,
    });
    line.sellable += input.quantity;
    entry.sellable += input.quantity;
  }
  if (input.condition !== "missing")
    line.receivedInspected = (line.receivedInspected ?? 0) + input.quantity;
  line.inspected += input.quantity;
  entry.inspected += input.quantity;
  entry.markModified("items");
  entry.inspections.push({
    itemIndex: input.itemIndex,
    condition: input.condition,
    quantity: input.quantity,
    reason: input.reason,
    actor,
    at: new Date(),
  });
  if (entry.inspected === entry.quantity) entry.status = "inspection_complete";
}

async function runAction(entry, order, session, input, actor) {
  const { action } = input;
  switch (action) {
    case "review":
      entry.status = "under_review";
      break;
    case "approve":
      if (
        order.orderStatus !== "delivered" ||
        !order.stockDeducted ||
        order.stockRestored ||
        !hasCapturedPayment(order)
      )
        throw conflict("Verify delivery and payment before approving the return");
      entry.status = "approved";
      break;
    case "reject":
    case "cancel":
      if (action === "cancel" && entry.reverse?.status === "pickup_failed")
        await cancelPickup(entry);
      entry.status = action === "reject" ? "rejected" : "cancelled";
      entry.holdsUnits = false;
      break;
    case "schedule_pickup":
    case "retry_pickup": {
      const { parcel } = await packageItems(entry.items);
      const booking = await provider.scheduleReversePickup({
        reference: entry.number,
        address: entry.pickupAddress,
        parcel,
        attempt: (entry.reverse?.attempt ?? 0) + 1,
        fault: input.fault,
      });
      const { attempts = [], ...previous } = entry.reverse ?? {};
      entry.reverse = {
        ...booking,
        parcel,
        bookedAt: new Date(),
        scheduledFor: input.scheduledFor,
        attempts: previous.awb ? [...attempts, previous] : attempts,
      };
      entry.status = booking.status;
      break;
    }
    case "cancel_pickup":
      await cancelPickup(entry);
      entry.status = "approved";
      break;
    case "receive": {
      const line = entry.items[input.itemIndex];
      const missing = line && line.inspected - (line.receivedInspected ?? 0);
      if (!line || line.received + missing + input.quantity > line.quantity)
        throw conflict("Receipt exceeds the ordered quantity");
      if (!input.quantity && entry.status === "inspection_pending")
        throw conflict("Enter a positive quantity for an additional receipt");
      line.received += input.quantity;
      entry.markModified("items");
      entry.received += input.quantity;
      entry.status = "inspection_pending";
      break;
    }
    case "inspect":
      await inspect(entry, input, actor, session);
      break;
    case "approve_refund":
      entry.refund = {
        amountPaise: await reserveRefund(entry, order, session),
        approvedBy: actor,
        approvedAt: new Date(),
        status: "approved",
      };
      entry.status = "refund_approved";
      break;
    case "reject_refund":
      entry.status = "refund_rejected";
      break;
    case "initiate_refund": {
      const amountPaise = await reserveRefund(entry, order, session);
      if (amountPaise !== entry.refund.amountPaise)
        throw conflict("The approved refund amount changed");
      const attempt = (entry.refund.attempt ?? 0) + 1;
      entry.refund = {
        ...entry.refund,
        attempt,
        status: amountPaise ? "pending" : "processed",
        method: "razorpay",
        startedAt: new Date(),
        lastEventAt: undefined,
        id: "rfnd_mock_" + entry._id + "_" + attempt,
        paymentId: order.payment.razorpayPaymentId,
      };
      entry.status = amountPaise ? "refund_pending" : "refunded";
      break;
    }
    case "complete":
      entry.status = "completed";
      break;
    case "note":
      entry.notes.push({ reason: input.reason, actor, at: new Date() });
      break;
  }
}

export async function applyReturnAction(id, input, actor, customer) {
  const { entry, notice } = await mongoose.connection.transaction(async (session) => {
    const filter = { _id: id, ...(customer && { customer }) };
    const target = await ReturnRequest.findOne(filter).session(session).select("order scope");
    if (!target) throw missing();
    if (target.scope !== "order" || !config.returns.enabled)
      throw conflict("This return is available for historical review.");
    const order = await getOrder(target.order, customer, session);
    const entry = await ReturnRequest.findOne(filter).session(session);
    const prior = entry.audit.find(({ key }) => key === input.key);
    if (prior) {
      if (prior.actor !== actor || prior.input !== JSON.stringify(input))
        throw conflict("This action key was already used for a different operation");
      return { entry };
    }
    const { action, reason } = input;
    const event = action === "carrier_event" || action === "refund_event";
    if (customer && action !== "cancel") throw new ApiError(403, "Action is not available");
    if (!event && action !== "note" && !allowed(entry, action))
      throw conflict("Action is unavailable for this request status");
    const previous = entry.status;
    if (event) {
      if (!recordEvent(entry, input)) return { entry };
    } else {
      await runAction(entry, order, session, input, actor);
    }
    entry.audit.push({
      key: input.key,
      input: JSON.stringify(input),
      action,
      previous,
      status: entry.status,
      reason: reason ?? (event ? input.outcome : action),
      actor,
      actorType: event ? "mock_provider" : customer ? "customer" : "admin",
      at: new Date(),
    });
    await entry.save({ session });
    return { entry, notice: previous === entry.status ? null : customerNotices[entry.status] };
  });
  if (notice && pushStubEnabled() && !pushEnabled()) {
    await sendTemplateToCustomer(notice, entry.customer, {
      orderNumber: entry.orderNumber,
      requestNumber: entry.number,
      link: "/account/orders/" + entry.order + "#order-returns",
    }).catch(() => logger.warn("Returns notification stub unavailable"));
  }
  return entry;
}

export async function getReturn(id, customer) {
  const row = await ReturnRequest.findOne({ _id: id, ...(customer && { customer }) }).select(
    "+evidence"
  );
  if (!row) throw missing();
  return row;
}

export async function quoteReverse(id) {
  const entry = await getReturn(id);
  if (entry.scope !== "order") throw conflict("This return is available for historical review.");
  const { parcel } = await packageItems(entry.items);
  return {
    parcel,
    options: await provider.getReverseRates({ parcel, address: entry.pickupAddress }),
  };
}

export async function reverseLabel(id) {
  const entry = await getReturn(id);
  if (!entry.reverse?.awb || entry.reverse.status === "cancelled")
    throw conflict("There is no active pickup label");
  return provider.getShippingLabel(entry.reverse);
}

export function returnListFilter(query, customer) {
  const filter = { ...(customer && { customer }) };
  if (query.orderId) filter.order = query.orderId;
  if (query.status) filter.status = query.status;
  if (query.queue) {
    filter.status ??= { $in: queues[query.queue] };
    filter.scope = "order";
  }
  if (query.from || query.to)
    filter.createdAt = {
      ...(query.from && { $gte: query.from }),
      ...(query.to && { $lte: query.to }),
    };
  if (query.search) {
    const match = new RegExp(query.search.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "i");
    filter.$or = ["number", "orderNumber", "customerSearch", "items.sku", "item.sku"].map(
      (key) => ({ [key]: match })
    );
    if (mongoose.isObjectIdOrHexString(query.search))
      filter.$or.push({ order: query.search }, { customer: query.search });
  }
  return filter;
}
