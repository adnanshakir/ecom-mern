import mongoose from "mongoose";
import { config } from "../config/config.js";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import ProductVariant from "../models/admin/productVariant.model.js";
import ReturnRequest from "../models/returnRequest.model.js";
import ApiError from "../utils/apiError.js";
import { adjustStock } from "../utils/inventory.js";
import { packageItems, provider, shippingRates } from "./shippingQuotes.js";
import { reconcileMockReturnRefund } from "./orderRefund.js";
import { returnReasons, returnTypes } from "./returnPolicies.js";
import { pushEnabled, pushStubEnabled, sendTemplateToCustomer } from "./notificationService.js";
import { logger } from "../config/logger.js";

const conflict = (message, code = "RETURN_CONFLICT") => new ApiError(409, message, code);
const missing = () => new ApiError(404, "Return request or order not found");
const same = (left, right) => String(left) === String(right);
const rupeesToPaise = (value) => Math.round(value * 100);
const timestamp = (value) => value && Number.isFinite(new Date(value).getTime());
const customerCancelable = ["requested", "under_review", "approved", "pickup_failed"];
const customerNotices = {
  approved: "post_delivery_approved",
  rejected: "post_delivery_rejected",
  pickup_scheduled: "post_delivery_pickup_scheduled",
  refunded: "post_delivery_refunded",
  replacement_shipped: "post_delivery_replacement_shipped",
};

export const returnActions = {
  review: ["requested"],
  approve: ["requested", "under_review"],
  reject: ["requested", "under_review", "manual_resolution", "inspection_failed"],
  cancel: [...customerCancelable, "manual_resolution"],
  schedule_pickup: ["approved"],
  retry_pickup: ["pickup_failed"],
  cancel_pickup: ["pickup_scheduled", "pickup_failed"],
  receive: ["received_at_warehouse", "inspection_pending"],
  inspect: ["inspection_pending"],
  initiate_refund: ["inspection_passed", "refund_failed"],
  settle_cod: ["refund_pending"],
  reselect: ["replacement_pending"],
  dispatch: ["inspection_passed", "replacement_pending"],
  complete: ["refunded", "replacement_delivered"],
  resolve: ["manual_resolution", "inspection_failed"],
  note: [],
  carrier_event: [],
  refund_event: [],
};

const reverseTransitions = {
  pickup_scheduled: ["pickup_failed", "picked_up", "in_transit", "received_at_warehouse"],
  pickup_failed: ["picked_up", "in_transit", "received_at_warehouse"],
  picked_up: ["in_transit", "received_at_warehouse"],
  in_transit: ["received_at_warehouse"],
};

export const returnStatuses = [
  ...new Set([
    "rejected",
    "cancelled",
    "completed",
    "refund_failed",
    "replacement_shipped",
    "picked_up",
    "in_transit",
    ...Object.values(returnActions).flat(),
  ]),
];

export function assertReturnsEnabled(req, res, next) {
  if (!config.returns.enabled) return next(missing());
  next();
}

async function getOrder(id, customer, session) {
  const filter = { _id: id, ...(customer && { customer }) };
  // All quantity allocations and financial actions for an order share its Mongo write lock.
  const order = session
    ? await Order.findOneAndUpdate(filter, { $inc: { postDeliveryRevision: 1 } }, { session })
    : await Order.findOne(filter);
  if (!order) throw missing();
  return order;
}

function deliveryTime(order, shipment) {
  if (
    order.orderStatus !== "delivered" ||
    !order.stockDeducted ||
    order.stockRestored ||
    shipment?.status !== "delivered" ||
    shipment.mode !== config.shipping.mode ||
    !timestamp(shipment.deliveredAt) ||
    shipment.deliveredAt < order.createdAt ||
    shipment.deliveredAt > new Date()
  )
    return null;
  return shipment.history.some(
    ({ status, at }) => status === "delivered" && Date.parse(at) === Number(shipment.deliveredAt)
  )
    ? shipment.deliveredAt
    : null;
}

function itemPricing(order, item) {
  const totalPaise = order.totalPaise ?? rupeesToPaise(order.total);
  const codFeePaise = order.codFeePaise ?? (order.payment.method === "cod" ? null : 0);
  const shippingPaise =
    order.shippingPaise ??
    (codFeePaise === null ? null : rupeesToPaise(order.shipping) - codFeePaise);
  const unitPricePaise = item.unitPricePaise ?? rupeesToPaise(item.unitPrice);
  const merchandise = order.items.reduce(
    (sum, line) => sum + (line.unitPricePaise ?? rupeesToPaise(line.unitPrice)) * line.quantity,
    0
  );
  const known =
    [unitPricePaise, totalPaise, merchandise, shippingPaise, codFeePaise].every(
      (value) => Number.isSafeInteger(value) && value >= 0
    ) &&
    totalPaise === merchandise + shippingPaise + codFeePaise &&
    order.payment.currency === "INR";
  return { known, unitPricePaise, shippingPaise, codFeePaise, totalPaise, currency: "INR" };
}

async function orderEligibility(order, session = null) {
  const shipment = await Shipment.findById(order._id).session(session).lean();
  const deliveryAt = deliveryTime(order, shipment);
  const existing = await ReturnRequest.find({ order: order._id, holdsUnits: true })
    .select("itemIndex quantity")
    .session(session)
    .lean();
  return {
    deliveryAt,
    items: order.items.map((item, itemIndex) => {
      const policy = item.returnPolicy;
      const deadline =
        deliveryAt && policy?.windowDays
          ? new Date(Number(deliveryAt) + policy.windowDays * 86400000)
          : null;
      const available =
        item.quantity -
        existing
          .filter((entry) => entry.itemIndex === itemIndex)
          .reduce((sum, entry) => sum + entry.quantity, 0);
      const issues = [];
      if (!deliveryAt) issues.push("A verified delivery date is required.");
      if (!policy) issues.push("This order has no saved returns policy.");
      else if (!policy.types.length) issues.push("The saved policy has no self-service options.");
      if (deadline && deadline < new Date()) issues.push("The request window has ended.");
      if (available < 1) issues.push("All delivered units are already assigned to requests.");
      if (!item.product || !item.variantId)
        issues.push("The original item requires manual verification.");
      const pricing = itemPricing(order, item);
      return {
        itemIndex,
        name: item.name,
        variant: item.variant,
        sku: item.sku,
        quantity: item.quantity,
        available: Math.max(0, available),
        deadline,
        policy,
        issues,
        canRequestAssistance: order.orderStatus === "delivered" && available > 0,
        reasons: policy?.reasons?.length ? policy.reasons : returnReasons,
        types: issues.length ? [] : policy.types,
        unitRefundPaise: pricing.known ? pricing.unitPricePaise : null,
      };
    }),
  };
}

function variantDescription(variant) {
  return variant.options?.map(({ name, value }) => `${name}: ${value}`).join(", ") || variant.sku;
}

async function exchangeOptions(item) {
  if (!item.variantId || !item.product) return [];
  const variants = await ProductVariant.find({
    product: item.product,
    _id: { $ne: item.variantId },
    isActive: true,
    stock: { $gt: 0 },
  })
    .select("sku options price salePrice stock")
    .lean();
  const price = item.unitPricePaise ?? rupeesToPaise(item.unitPrice);
  return variants
    .filter((variant) => rupeesToPaise(variant.salePrice ?? variant.price) === price)
    .map((variant) => ({
      id: variant._id,
      name: variantDescription(variant),
      stock: variant.stock,
    }));
}

export async function inspectEligibility(orderId, customer) {
  const order = await getOrder(orderId, customer);
  const result = await orderEligibility(order);
  const items = await Promise.all(
    result.items.map(async (line) => ({
      ...line,
      exchangeOptions: line.types.includes("exchange")
        ? await exchangeOptions(order.items[line.itemIndex])
        : [],
    }))
  );
  return { ...result, items, pickupAddress: order.shippingAddress };
}

async function checkReplacement(entry, session) {
  const variant =
    entry.replacement?.variantId &&
    (await ProductVariant.findOne({
      _id: entry.replacement.variantId,
      product: entry.item.product,
      isActive: true,
    }).session(session));
  if (!variant || variant.stock < entry.quantity)
    throw conflict("The requested replacement is unavailable", "RETURN_STOCK_UNAVAILABLE");
  if (
    entry.type === "exchange" &&
    (same(variant._id, entry.item.variantId) ||
      rupeesToPaise(variant.salePrice ?? variant.price) !== entry.pricing.unitPricePaise)
  )
    throw conflict("Price differences require manual review or a new purchase", "EXCHANGE_PRICE");
  return variant;
}

export async function openReturn(orderId, customer, input, admin) {
  return mongoose.connection.transaction(async (session) => {
    const order = await getOrder(orderId, customer, session);
    const prior = await ReturnRequest.findOne({ order: orderId, submissionKey: input.key })
      .session(session)
      .select("+evidence");
    if (prior) {
      const identical =
        prior.itemIndex === input.itemIndex &&
        prior.type === input.type &&
        prior.quantity === input.quantity &&
        prior.reason === input.reason &&
        prior.description === input.description &&
        Boolean(prior.eligibility.assisted) === Boolean(input.assisted || admin) &&
        (input.type !== "exchange" ||
          same(prior.replacement?.variantId, input.replacementVariantId)) &&
        JSON.stringify(prior.evidence) === JSON.stringify(input.evidence);
      if (!identical) throw conflict("This submission key already belongs to a different request");
      return prior;
    }
    const { deliveryAt, items } = await orderEligibility(order, session);
    const line = items[input.itemIndex];
    if (!line || input.quantity > line.available)
      throw conflict(
        "Requested quantity exceeds the available delivered quantity",
        "RETURN_QUANTITY"
      );
    const item = order.items[input.itemIndex];
    const assisted = Boolean(input.assisted || admin);
    if (
      assisted
        ? !line.canRequestAssistance
        : !line.types.includes(input.type) || !line.reasons.includes(input.reason)
    )
      throw conflict(
        "This item requires support review for the selected resolution",
        "RETURN_INELIGIBLE"
      );
    const id = new mongoose.Types.ObjectId();
    const status = assisted ? "manual_resolution" : "requested";
    const replacementVariantId =
      input.type === "exchange" ? input.replacementVariantId : item.variantId;
    const entry = new ReturnRequest({
      _id: id,
      number: "RET-" + id.toString().toUpperCase(),
      order: order._id,
      orderNumber: order.orderNumber,
      customer: order.customer,
      customerSearch: [order.shippingAddress.fullName, order.shippingAddress.phone].filter(Boolean),
      itemIndex: input.itemIndex,
      item: item.toObject(),
      quantity: input.quantity,
      type: input.type,
      reason: input.reason,
      description: input.description,
      evidence: input.evidence,
      pickupAddress: order.shippingAddress.toObject(),
      deliveryAt,
      eligibility: { policy: line.policy, deadline: line.deadline, assisted },
      pricing: itemPricing(order, item),
      replacement: input.type === "return" ? undefined : { variantId: replacementVariantId },
      status,
      submissionKey: input.key,
      audit: [
        {
          status,
          action: "submit",
          reason: input.reason,
          actor: admin ?? String(order.customer),
          actorType: admin ? "admin" : "customer",
          at: new Date(),
        },
      ],
    });
    if (!assisted && entry.type !== "return") {
      const variant = await checkReplacement(entry, session);
      entry.replacement = {
        variantId: variant._id,
        sku: variant.sku,
        name: variantDescription(variant),
      };
    }
    await entry.save({ session });
    return entry;
  });
}

function allowed(entry, action) {
  if (!returnActions[action]?.includes(entry.status)) return false;
  if (
    action === "cancel" &&
    entry.reverse &&
    !["cancelled", "pickup_failed"].includes(entry.reverse.status)
  )
    return false;
  if (action === "initiate_refund" && (entry.type !== "return" || !entry.pricing.known))
    return false;
  if (action === "settle_cod" && entry.refund?.method !== "cod") return false;
  if (action === "reselect" && entry.type !== "exchange") return false;
  if (action === "dispatch" && entry.type === "return") return false;
  return true;
}

export function returnView(entry, admin = false) {
  const data = entry.toObject?.() ?? entry;
  if (admin)
    return {
      ...data,
      actions: Object.keys(returnActions).filter((action) => allowed(data, action)),
      reverseEvents: reverseTransitions[data.status] ?? [],
      replacementEvents: data.status === "replacement_shipped" ? ["in_transit", "delivered"] : [],
    };
  const {
    _id,
    number,
    order,
    itemIndex,
    item,
    quantity,
    type,
    reason,
    description,
    status,
    evidence,
    audit,
    reverse,
    replacement,
    refund,
    eligibility,
    pricing,
  } = data;
  return {
    _id,
    number,
    order,
    itemIndex,
    item: { name: item.name, variant: item.variant, sku: item.sku, image: item.image },
    quantity,
    type,
    reason,
    description,
    status,
    evidence,
    deadline: eligibility?.deadline,
    estimatePaise: type === "return" && pricing?.known ? pricing.unitPricePaise * quantity : null,
    reverse: reverse && { awb: reverse.awb, courier: reverse.courier, status: reverse.status },
    replacement: replacement && {
      sku: replacement.sku,
      name: replacement.name,
      awb: replacement.awb,
      courier: replacement.courier,
      status: replacement.status,
    },
    refund: refund && { status: refund.status, amountPaise: refund.amountPaise },
    timeline: audit
      .filter(({ action }) => !["note", "inspect", "receive"].includes(action))
      .map(({ status, action, at, reason }) => ({
        status,
        at,
        reason: action === "reject" ? reason : undefined,
      })),
    canCancel: allowed(data, "cancel"),
  };
}

async function reserveRefund(entry, order, session) {
  const shipment = await Shipment.findById(order._id).session(session);
  const cod = order.payment.method === "cod";
  const paid = cod
    ? shipment?.codCollection?.status === "collected"
    : order.payment.method === "razorpay" &&
      order.payment.status === "paid" &&
      order.payment.paidAt &&
      order.payment.razorpayPaymentId &&
      order.payment.gatewayMode === "test";
  if (!paid || ["pending", "processing"].includes(order.payment.refundStatus))
    throw conflict("Confirm settlement of the original payment before issuing a refund");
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
  const amountPaise = entry.pricing.unitPricePaise * entry.quantity;
  if (!Number.isSafeInteger(used) || used < 0 || amountPaise > entry.pricing.totalPaise - used)
    throw conflict("The remaining payment balance is too low", "RETURN_REFUND_BALANCE");
  return amountPaise;
}

function recordEvent(entry, input) {
  if (input.action === "refund_event") {
    const refund = entry.refund;
    if (
      !["refund_pending", "refund_failed"].includes(entry.status) ||
      refund?.method !== "razorpay" ||
      input.reference !== refund.id ||
      input.occurredAt < new Date(refund.approvedAt) ||
      (refund.lastEventAt && input.occurredAt < new Date(refund.lastEventAt))
    )
      return false;
    if (refund.status === input.outcome) return false;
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
  const leg = input.leg === "reverse" ? entry.reverse : entry.replacement;
  if (
    !leg?.awb ||
    leg.awb !== input.reference ||
    input.occurredAt < new Date(leg.bookedAt) ||
    (leg.lastEventAt && input.occurredAt < new Date(leg.lastEventAt))
  )
    return false;
  if (input.leg === "reverse") {
    if (!reverseTransitions[entry.status]?.includes(input.outcome)) return false;
    entry.reverse = { ...leg, status: input.outcome, lastEventAt: input.occurredAt };
    entry.status = input.outcome;
  } else {
    if (
      entry.status !== "replacement_shipped" ||
      leg.status === input.outcome ||
      !["in_transit", "delivered"].includes(input.outcome)
    )
      return false;
    entry.replacement = { ...leg, status: input.outcome, lastEventAt: input.occurredAt };
    if (input.outcome === "delivered") entry.status = "replacement_delivered";
  }
  return true;
}

async function runAction(entry, order, session, input, actor) {
  const { action, reason } = input;
  switch (action) {
    case "review":
      entry.status = "under_review";
      break;
    case "approve":
      if (
        !entry.deliveryAt ||
        order.orderStatus !== "delivered" ||
        !order.stockDeducted ||
        order.stockRestored
      )
        throw conflict("Verify delivery and the original inventory allocation before approval");
      if (!entry.pricing.known && entry.type === "return")
        throw conflict("Verify the historical payment with support before approving a refund");
      if (entry.type !== "return") await checkReplacement(entry, session);
      entry.status = "approved";
      break;
    case "reject":
    case "cancel":
      if (action === "cancel" && entry.reverse?.status === "pickup_failed") {
        const result = await provider.cancelShipment(entry.reverse);
        if (!result.confirmed) throw conflict("Pickup cancellation is unconfirmed");
        entry.reverse = { ...entry.reverse, status: "cancelled" };
      }
      entry.status = action === "reject" ? "rejected" : "cancelled";
      entry.holdsUnits =
        entry.received > 0 || Boolean(entry.reverse && entry.reverse.status !== "cancelled");
      break;
    case "schedule_pickup":
    case "retry_pickup": {
      const { parcel } = await packageItems([
        { variantId: entry.item.variantId, quantity: entry.quantity },
      ]);
      const attempt = (entry.reverse?.attempt ?? 0) + 1;
      const booking = await provider.scheduleReversePickup({
        reference: entry.number,
        address: entry.pickupAddress,
        parcel,
        attempt,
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
    case "cancel_pickup": {
      const result = await provider.cancelShipment(entry.reverse);
      if (!result.confirmed) throw conflict("Pickup cancellation is unconfirmed");
      entry.reverse = { ...entry.reverse, status: "cancelled" };
      entry.status = "approved";
      break;
    }
    case "receive": {
      const missing = entry.inspections
        .filter((row) => row.condition === "missing")
        .reduce((sum, row) => sum + row.quantity, 0);
      if (entry.received + missing + input.quantity > entry.quantity)
        throw conflict("Receipt exceeds the requested quantity");
      if (input.quantity === 0 && entry.status === "inspection_pending")
        throw conflict("Record a positive quantity for an additional receipt");
      entry.received += input.quantity;
      entry.status = "inspection_pending";
      break;
    }
    case "inspect": {
      const missingUnits = input.condition === "missing";
      if (
        entry.inspected + input.quantity > entry.quantity ||
        (!missingUnits &&
          input.quantity >
            entry.received -
              entry.inspected +
              entry.inspections
                .filter((row) => row.condition === "missing")
                .reduce((sum, row) => sum + row.quantity, 0))
      )
        throw conflict("Inspection exceeds the available quantity");
      const markedMissing = entry.inspections
        .filter((row) => row.condition === "missing")
        .reduce((sum, row) => sum + row.quantity, 0);
      if (missingUnits && entry.received + markedMissing + input.quantity > entry.quantity)
        throw conflict("Already received units cannot be marked missing");
      if (input.condition === "sellable") {
        await adjustStock({
          variantId: entry.item.variantId,
          type: "return",
          quantity: input.quantity,
          userId: actor,
          orderId: order._id,
          reference: entry.number,
          reason: "Post-delivery return inspection",
          session,
        });
        entry.sellable += input.quantity;
      }
      entry.inspected += input.quantity;
      entry.inspections.push({
        condition: input.condition,
        quantity: input.quantity,
        reason,
        actor,
        at: new Date(),
      });
      if (entry.inspected === entry.quantity) {
        const passed = entry.type === "return" ? "inspection_passed" : "replacement_pending";
        entry.status = entry.sellable === entry.quantity ? passed : "inspection_failed";
      }
      break;
    }
    case "initiate_refund": {
      const amountPaise = await reserveRefund(entry, order, session);
      const attempt = (entry.refund?.attempt ?? 0) + 1;
      const method = order.payment.method;
      entry.refund = {
        amountPaise,
        attempt,
        method,
        status: amountPaise ? "pending" : "processed",
        approvedBy: actor,
        approvedAt: new Date(),
        ...(method === "razorpay" && {
          id: `rfnd_mock_${entry._id}_${attempt}`,
          paymentId: order.payment.razorpayPaymentId,
        }),
      };
      entry.status = amountPaise ? "refund_pending" : "refunded";
      break;
    }
    case "settle_cod":
      entry.refund = {
        ...entry.refund,
        status: "processed",
        settlementReference: input.reference,
        settledBy: actor,
        settledAt: new Date(),
      };
      entry.status = "refunded";
      break;
    case "reselect":
      entry.replacement = { variantId: input.replacementVariantId };
      await checkReplacement(entry, session);
      break;
    case "dispatch": {
      const variant = await checkReplacement(entry, session);
      const items = [{ variantId: variant._id, quantity: entry.quantity }];
      const { parcel, options } = await shippingRates(items, entry.pickupAddress, "prepaid");
      const booking = await provider.createShipment({
        order: { orderNumber: entry.number + "-REPLACEMENT" },
        parcel,
        option: options[0],
        fault: input.fault,
        replacement: true,
      });
      await adjustStock({
        variantId: variant._id,
        type: "sale",
        quantity: entry.quantity,
        userId: actor,
        orderId: order._id,
        reference: entry.number,
        reason: "Replacement fulfilment",
        session,
      });
      entry.replacement = {
        variantId: variant._id,
        sku: variant.sku,
        name: variantDescription(variant),
        ...booking,
        parcel,
        bookedAt: new Date(),
        status: "created",
        customerChargePaise: 0,
        codAmountPaise: 0,
      };
      entry.status = "replacement_shipped";
      break;
    }
    case "complete":
      entry.status = "completed";
      break;
    case "resolve":
      if (entry.status === "inspection_failed") {
        entry.status = entry.type === "return" ? "inspection_passed" : "replacement_pending";
      } else {
        if (!entry.deliveryAt && (!input.deliveryAt || input.deliveryAt < order.createdAt))
          throw conflict("Record the verified historical delivery date");
        entry.deliveryAt ??= input.deliveryAt;
        if (!entry.item.variantId || !entry.item.product)
          throw conflict("The original order line must identify the fulfilment variant");
        if (entry.type !== "return") {
          if (entry.type === "exchange" && input.replacementVariantId)
            entry.replacement = { variantId: input.replacementVariantId };
          await checkReplacement(entry, session);
        }
        entry.status = "under_review";
      }
      break;
    case "note":
      entry.notes.push({ reason, actor, at: new Date() });
      break;
  }
}

export async function applyReturnAction(id, input, actor, customer) {
  const { entry, notice } = await mongoose.connection.transaction(async (session) => {
    const filter = { _id: id, ...(customer && { customer }) };
    const target = await ReturnRequest.findOne(filter).session(session).select("order");
    if (!target) throw missing();
    const order = await getOrder(target.order, customer, session);
    const entry = await ReturnRequest.findOne(filter).session(session);
    const existing = entry.audit.find(({ key }) => key === input.key);
    if (existing) {
      if (
        existing.action !== input.action ||
        existing.actor !== actor ||
        existing.input !== JSON.stringify(input)
      )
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
    } else await runAction(entry, order, session, input, actor);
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
  if (notice && config.returns.enabled && pushStubEnabled() && !pushEnabled()) {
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
  const { parcel } = await packageItems([
    { variantId: entry.item.variantId, quantity: entry.quantity },
  ]);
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
  if (returnTypes.includes(query.type)) filter.type = query.type;
  if (query.status) filter.status = query.status;
  const queues = {
    approval: ["requested", "under_review", "manual_resolution"],
    pickup: ["approved", "pickup_scheduled", "pickup_failed"],
    inspection: ["received_at_warehouse", "inspection_pending", "inspection_failed"],
    refund: ["inspection_passed", "refund_pending", "refund_failed"],
    replacement: ["inspection_passed", "replacement_pending"],
  };
  if (query.queue) {
    filter.status ??= { $in: queues[query.queue] };
    if (query.queue === "refund") filter.type = "return";
    if (query.queue === "replacement") filter.type = { $in: ["exchange", "replacement"] };
  }
  if (query.from || query.to)
    filter.createdAt = {
      ...(query.from && { $gte: query.from }),
      ...(query.to && { $lte: query.to }),
    };
  if (query.search) {
    const match = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = ["number", "orderNumber", "customerSearch", "item.sku"].map((key) => ({
      [key]: match,
    }));
    if (mongoose.isObjectIdOrHexString(query.search))
      filter.$or.push({ order: query.search }, { customer: query.search });
  }
  return filter;
}
