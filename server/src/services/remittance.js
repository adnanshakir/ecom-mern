import { logger } from "../config/logger.js";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Order from "../models/customer/order.model.js";
import Shipment from "../models/shipment.model.js";
import Remittance, { RemittanceAudit, RemittanceDay } from "../models/remittance.model.js";
import { config } from "../config/config.js";
import { provider } from "./shippingQuotes.js";
import { indiaDateTime } from "../utils/shippingDates.js";
import ApiError from "../utils/apiError.js";

const scope = {
  mode: config.shipping.mode,
  provider: config.shipping.provider,
};
const pageSize = 25;
const active = { superseded: { $ne: true } };
const dateKey = (date) => scope.mode + ":" + date;
const ledgerKey = scope.mode + ":ledger";

async function ensureDay(id, fields) {
  try {
    await RemittanceDay.updateOne({ _id: id }, { $setOnInsert: fields }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}

function reconcile({ entries, summaries, matches, order, otherDate }) {
  const [entry] = entries;
  const [booking] = matches;
  const issues = [];
  if (!entry.awb) issues.push("missing_awb");
  else if (matches.length === 0) issues.push("unknown_awb");
  else if (matches.length !== 1) issues.push("ambiguous_booking");
  const orderId = booking?.order;
  const expectedPaise = order?.totalPaise ?? (order ? Math.round(order.total * 100) : null);
  if (
    booking &&
    (!entry.orderReference ||
      entry.orderReference !== (booking.bookingReference || order?.orderNumber))
  )
    issues.push("order_reference_mismatch");
  if (order && order.payment.method !== "cod") issues.push("non_cod_order");
  if (booking && (booking.status !== "delivered" || order?.orderStatus === "cancelled"))
    issues.push("booking_not_delivered");
  if (booking?.codCollection?.status === "disputed") issues.push("collection_conflict");
  if (entries.length > 1) issues.push("duplicate_awb_entry");
  if (otherDate) issues.push("awb_reported_on_multiple_dates");
  if (summaries.length !== 1)
    issues.push(summaries.length ? "multiple_summaries" : "missing_summary");
  if (entry.amountPaise === null) issues.push("unknown_reported_amount");
  if (booking && !order) issues.push("order_missing");
  if (issues.length)
    return {
      status: "disputed",
      issues,
      orderId,
      expectedPaise,
      historical: booking?.historical,
      bookingReference: booking?.bookingReference,
    };
  const collection = booking?.codCollection;
  const collectedPaise =
    collection?.status === "collected"
      ? (collection.amountPaise ?? (collection.source === "mock" ? expectedPaise : null))
      : null;
  const references = {
    orderId,
    expectedPaise,
    collectedPaise,
    remittanceId: summaries[0].key,
    bookingReference: booking.bookingReference,
    historical: booking.historical,
  };
  if (entry.amountPaise !== expectedPaise)
    return {
      ...references,
      status:
        entry.amountPaise >= 0 && entry.amountPaise < expectedPaise
          ? "partially_reconciled"
          : "disputed",
      issues: ["reported_amount_differs_from_expected_cod"],
    };
  if (collectedPaise === null)
    return {
      ...references,
      status: "reported",
      issues: ["collection_unconfirmed"],
    };
  if (collectedPaise !== entry.amountPaise)
    return {
      ...references,
      status: "disputed",
      issues: ["reported_amount_differs_from_confirmed_collection"],
    };
  return { ...references, status: "reconciled", issues: [] };
}

function snapshot(row) {
  return {
    reported: row.reported,
    reconciliation: row.reconciliation,
    superseded: row.superseded === true,
    evidenceVersion: row.evidenceVersion ?? null,
  };
}

async function saveRecord(filter, values, actor, session, superseded = false) {
  const previous = await Remittance.findOne(filter).session(session).lean();
  const priorReconciliation = { ...previous?.reconciliation };
  delete priorReconciliation.review;
  if (
    previous?.reconciliation?.status === "reconciled" &&
    values.reconciliation.status !== "reconciled"
  ) {
    values.reconciliation.previousMatch = priorReconciliation;
  }
  if (previous?.reconciliation?.previousMatch && values.reconciliation.status !== "reconciled")
    values.reconciliation.previousMatch = previous.reconciliation.previousMatch;
  if (
    previous &&
    (previous.superseded === true) === superseded &&
    JSON.stringify({
      reported: previous.reported,
      reconciliation: priorReconciliation,
    }) === JSON.stringify(values)
  )
    return previous;
  const evidence = { ...values, superseded, evidenceVersion: randomUUID() };
  const record = await Remittance.findOneAndUpdate(
    filter,
    { $set: evidence },
    {
      upsert: true,
      returnDocument: "after",
      session,
    }
  );
  await RemittanceAudit.create(
    [
      {
        record: record._id,
        mode: scope.mode,
        previous: previous && snapshot(previous),
        snapshot: evidence,
        actor,
      },
    ],
    { session }
  );
  return record;
}

async function supersedeOmitted(date, type, keys, actor, session) {
  const omitted = await Remittance.find({
    ...scope,
    ...active,
    date,
    type,
    key: { $nin: keys },
  })
    .session(session)
    .lean();
  for (const row of omitted) {
    const reconciliation = { ...row.reconciliation };
    delete reconciliation.review;
    await saveRecord(
      { ...scope, date, type, key: row.key },
      { reported: row.reported, reconciliation },
      actor,
      session,
      true
    );
  }
  return omitted.map((row) => row.key);
}

async function captureDay(date, summaries, details, actor, session) {
  for (const summary of summaries) {
    if (!summary.remittanceId)
      throw new ApiError(502, "Provider returned a remittance without an identifier");
    await saveRecord(
      { ...scope, date, type: "summary", key: summary.remittanceId },
      { reported: summary, reconciliation: { status: "reported" } },
      actor,
      session
    );
  }
  await supersedeOmitted(
    date,
    "summary",
    summaries.map((row) => row.remittanceId),
    actor,
    session
  );
  if (!details) return;
  const groups = new Map();
  for (const entry of details) {
    const key = entry.awb || "(missing AWB)";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const omitted = await supersedeOmitted(date, "detail", [...groups.keys()], actor, session);
  await reconcileDetails(date, groups, actor, session);

  // Re-evaluate duplicate-date disputes when an AWB appears or disappears from this date.
  const otherRows = await Remittance.find({
    ...scope,
    ...active,
    type: "detail",
    date: { $ne: date },
    key: { $in: [...groups.keys(), ...omitted] },
  })
    .session(session)
    .lean();
  const otherDays = new Map();
  for (const row of otherRows) {
    if (!otherDays.has(row.date)) otherDays.set(row.date, new Map());
    otherDays.get(row.date).set(row.key, row.reported);
  }
  for (const [otherDate, otherGroups] of otherDays)
    await reconcileDetails(otherDate, otherGroups, actor, session);
}

async function reconcileDetails(date, groups, actor, session) {
  if (!groups.size) return;
  const summaryRows = await Remittance.find({
    ...scope,
    ...active,
    date,
    type: "summary",
  })
    .session(session)
    .lean();
  const awbs = [...groups.keys()];
  const shipments = await Shipment.find({
    ...scope,
    $or: [{ awb: { $in: awbs } }, { "previousBookings.awb": { $in: awbs } }],
  })
    .session(session)
    .lean();
  const orders = await Order.find({
    _id: { $in: shipments.map((shipment) => shipment._id) },
  })
    .session(session)
    .lean();
  const orderById = new Map(orders.map((order) => [String(order._id), order]));
  const bookings = new Map();
  for (const shipment of shipments) {
    for (const booking of [shipment, ...shipment.previousBookings]) {
      if (!groups.has(booking.awb)) continue;
      if (!bookings.has(booking.awb)) bookings.set(booking.awb, []);
      bookings.get(booking.awb).push({
        ...booking,
        order: shipment._id,
        historical: booking !== shipment,
      });
    }
  }
  const otherRows = await Remittance.find({
    ...scope,
    ...active,
    type: "detail",
    date: { $ne: date },
    key: { $in: awbs },
  })
    .session(session)
    .lean();
  const otherAwbs = new Set(otherRows.map((row) => row.key));
  for (const [key, entries] of groups) {
    const matches = bookings.get(key) || [];
    const order = orderById.get(String(matches[0]?.order));
    if (
      matches.length === 1 &&
      !matches[0].historical &&
      order?.payment.method === "cod" &&
      entries.some(
        (entry) =>
          entry.amountPaise > 0 &&
          entry.orderReference === (matches[0].bookingReference || order.orderNumber)
      ) &&
      ["rto_initiated", "rto_in_transit", "rto_delivered", "return_received", "cancelled"].includes(
        matches[0].status
      )
    ) {
      await Shipment.updateOne(
        { ...scope, _id: order._id, awb: key, status: matches[0].status },
        { $set: { "codCollection.status": "disputed" }, $inc: { __v: 1 } },
        { session }
      );
      matches[0].codCollection = {
        ...matches[0].codCollection,
        status: "disputed",
      };
    }
    const reconciliation = reconcile({
      entries,
      summaries: summaryRows,
      matches,
      order,
      otherDate: otherAwbs.has(key),
    });
    await saveRecord(
      { ...scope, date, type: "detail", key },
      { reported: entries, reconciliation },
      actor,
      session
    );
  }
}

export async function syncRemittance(date, actor, { due = false } = {}) {
  const _id = dateKey(date);
  await ensureDay(_id, { ...scope, date });
  await ensureDay(ledgerKey, { mode: scope.mode });
  const now = new Date();
  const claim = randomUUID();
  const lock = await RemittanceDay.findOneAndUpdate(
    {
      _id,
      $or: [{ claimUntil: null }, { claimUntil: { $lte: now } }],
      ...(due && {
        $and: [{ $or: [{ nextSyncAt: null }, { nextSyncAt: { $lte: now } }] }],
      }),
    },
    {
      $set: {
        claim,
        claimUntil: new Date(now.getTime() + 2 * config.shipping.timeoutMs + 300_000),
      },
    }
  );
  if (!lock) {
    if (due) return null;
    throw new ApiError(409, "Remittance date is already being synchronized");
  }
  const detailsEnabled = scope.mode !== "staging" || Boolean(config.shipping.remittanceDetailsUrl);
  let success = false;
  try {
    const summaries = await provider.getRemittances(date);
    const details = detailsEnabled ? await provider.getRemittanceDetails(date) : null;
    await mongoose.connection.transaction(async (session) => {
      await RemittanceDay.updateOne({ _id: ledgerKey }, { $inc: { revision: 1 } }, { session });
      const held = await RemittanceDay.updateOne(
        { _id, claim },
        { $set: { lastSyncedAt: new Date() } },
        { session }
      );
      if (!held.matchedCount) throw new ApiError(409, "Remittance claim expired");
      await captureDay(date, summaries, details, actor, session);
    });
    success = true;
    return {
      summaries: summaries.length,
      details: details?.length ?? null,
      detailsEnabled,
    };
  } finally {
    await RemittanceDay.updateOne(
      { _id, claim },
      {
        $unset: { claim: 1, claimUntil: 1 },
        $set: {
          nextSyncAt: new Date(
            Date.now() + (success ? config.shipping.remittanceSyncMinutes : 15) * 60_000
          ),
        },
      }
    );
  }
}

export async function confirmCodCollection(orderId, admin) {
  const order = await Order.findOne({
    _id: orderId,
    "payment.method": "cod",
    codConfirmedAt: { $type: "date" },
  });
  if (!order) throw new ApiError(409, "A confirmed COD order is required");
  const amountPaise = order.totalPaise ?? Math.round(order.total * 100);
  const shipment = await Shipment.findOneAndUpdate(
    {
      ...scope,
      _id: orderId,
      status: "delivered",
      "codCollection.status": { $nin: ["collected", "disputed"] },
    },
    {
      $set: {
        codCollection: {
          amountPaise,
          status: "collected",
          source: "admin",
          admin: new mongoose.Types.ObjectId(admin),
          at: new Date(),
        },
      },
      $inc: { __v: 1 },
    },
    { returnDocument: "after" }
  );
  if (shipment) return shipment.codCollection;
  const existing = await Shipment.findOne({
    ...scope,
    _id: orderId,
    status: "delivered",
    "codCollection.status": "collected",
  });
  if (existing) return existing.codCollection;
  throw new ApiError(409, "A delivered COD shipment with no collection dispute is required");
}

export async function pendingCod({ page }) {
  const records = await Shipment.aggregate([
    { $match: { ...scope, status: "delivered" } },
    {
      $lookup: {
        from: Order.collection.name,
        localField: "_id",
        foreignField: "_id",
        as: "order",
      },
    },
    { $unwind: "$order" },
    { $match: { "order.payment.method": "cod" } },
    {
      $lookup: {
        from: Remittance.collection.name,
        localField: "awb",
        foreignField: "key",
        as: "matching",
        pipeline: [{ $match: { ...scope, ...active, type: "detail" } }, { $limit: 1 }],
      },
    },
    { $match: { "matching.0": { $exists: false } } },
    { $sort: { deliveredAt: -1, _id: -1 } },
    { $skip: (page - 1) * pageSize },
    { $limit: pageSize + 1 },
    {
      $project: {
        awb: 1,
        deliveredAt: 1,
        "order.orderNumber": 1,
        "order.totalPaise": 1,
        "codCollection.status": 1,
      },
    },
  ]);
  return {
    records: records.slice(0, pageSize),
    hasMore: records.length > pageSize,
  };
}

export async function reviewRemittance(id, evidenceVersion, note, actor) {
  return mongoose.connection.transaction(async (session) => {
    const filter = {
      ...scope,
      ...active,
      _id: id,
      type: "detail",
      evidenceVersion,
    };
    const record = await Remittance.findOneAndUpdate(
      filter,
      { $set: { "reconciliation.review": { note, actor, at: new Date() } } },
      { returnDocument: "before", session }
    ).lean();
    if (!record)
      throw new ApiError(409, "Remittance evidence changed. Review the refreshed details.");
    const updated = await Remittance.findById(id).session(session).lean();
    await RemittanceAudit.create(
      [
        {
          record: record._id,
          mode: scope.mode,
          previous: snapshot(record),
          snapshot: snapshot(updated),
          actor,
        },
      ],
      { session }
    );
    return updated;
  });
}

export async function listRemittances({ date, page, search }, type) {
  const filter = { ...scope, ...active, date, type };
  if (search && type === "detail") {
    const exact = new RegExp("^" + search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ key: exact }, { "reported.orderReference": exact }];
  }
  const records = await Remittance.find(filter)
    .sort({ key: 1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize + 1)
    .lean();
  const discrepancies =
    type === "detail"
      ? await Remittance.countDocuments({
          ...scope,
          ...active,
          date,
          type,
          "reconciliation.status": {
            $in: ["disputed", "partially_reconciled"],
          },
        })
      : undefined;
  return {
    records: records.slice(0, pageSize),
    hasMore: records.length > pageSize,
    discrepancies,
  };
}

export async function mockRemittanceScenario(date, mockScenario) {
  await RemittanceDay.updateOne(
    { _id: dateKey(date) },
    { $set: { ...scope, date, mockScenario } },
    { upsert: true }
  );
  return { date, mockScenario };
}

async function isBalancedDate(date) {
  const records = await Remittance.find({ ...scope, ...active, date })
    .select("type reported reconciliation.status")
    .lean();
  const summaries = records.filter((row) => row.type === "summary");
  const details = records.filter((row) => row.type === "detail");
  if (!summaries.length && !details.length) return true;
  const generated = summaries[0]?.reported.codGeneratedPaise;
  // The details endpoint does not identify a summary. Balance only unambiguous evidence.
  return (
    summaries.length === 1 &&
    Number.isSafeInteger(generated) &&
    details.length > 0 &&
    details.every((row) => row.reconciliation.status === "reconciled") &&
    details.reduce((total, row) => total + row.reported[0].amountPaise, 0) === generated
  );
}

export async function syncDueRemittances() {
  const yesterday = indiaDateTime(new Date(Date.now() - 86400_000)).slice(0, 10);
  const today = indiaDateTime().slice(0, 10);
  const days = await RemittanceDay.find({
    mode: scope.mode,
    nextSyncAt: { $lte: new Date() },
    date: {
      $gte: indiaDateTime(new Date(Date.now() - 7 * 86400_000)).slice(0, 10),
      $lt: yesterday,
    },
  })
    .sort({ nextSyncAt: 1 })
    .limit(2)
    .lean();
  for (const date of [today, yesterday, ...days.map((day) => day.date)]) {
    if (date < yesterday) {
      if (await isBalancedDate(date)) {
        await RemittanceDay.updateOne(
          { _id: dateKey(date), nextSyncAt: { $lte: new Date() } },
          {
            $set: { nextSyncAt: new Date(Date.now() + 86400_000) },
          }
        );
        continue;
      }
    }
    await syncRemittance(date, undefined, { due: true }).catch(() =>
      logger.warn("Remittance synchronization unavailable")
    );
  }
}
