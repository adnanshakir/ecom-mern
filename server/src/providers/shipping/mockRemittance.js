import Shipment from "../../models/shipment.model.js";
import Order from "../../models/customer/order.model.js";
import { RemittanceDay } from "../../models/remittance.model.js";
import { remittanceSummary, remittanceDetail } from "./remittance.js";

async function fixture(date) {
  const day = await RemittanceDay.findById("mock:" + date);
  const scenario = day?.mockScenario || "matching";
  const shipments = await Shipment.find({
    mode: "mock",
    provider: "mock",
    status: "delivered",
    "codCollection.status": "collected",
  })
    .sort({ _id: 1 })
    .limit(50)
    .lean();
  const orders = await Order.find({
    _id: { $in: shipments.map((row) => row._id) },
    "payment.method": "cod",
  }).lean();
  const byId = new Map(orders.map((order) => [String(order._id), order]));
  const entries = shipments.flatMap((shipment) => {
    const order = byId.get(String(shipment._id));
    if (
      !order ||
      (shipment.codCollection.remittanceDate && shipment.codCollection.remittanceDate !== date)
    )
      return [];
    if (
      !shipment.codCollection.remittanceDate &&
      shipment.codCollection.at?.toISOString().slice(0, 10) !== date
    )
      return [];
    const amount = order.totalPaise ?? Math.round(order.total * 100);
    return [
      {
        airway_bill_no: shipment.awb,
        order_no: shipment.bookingReference || order.orderNumber,
        price: rupees(amount),
        delivered_date: shipment.deliveredAt?.toISOString(),
      },
    ];
  });
  return { scenario, entries };
}

const rupees = (value) => `${Math.trunc(value / 100)}.${String(value % 100).padStart(2, "0")}`;

export async function mockRemittances(date) {
  const { scenario, entries } = await fixture(date);
  if (!entries.length && scenario === "matching") return [];
  const amount = entries.reduce((total, entry) => total + remittanceDetail(entry).amountPaise, 0);
  return [
    remittanceSummary({
      remittance_id: "MOCK-" + date + "-1",
      remittance_date: date,
      cod_generated: rupees(amount),
      cod_remitted: rupees(scenario === "deductions" ? Math.max(amount - 100, 0) : amount),
      transaction_charges: scenario === "deductions" ? "1.00" : "0.00",
    }),
    ...(scenario === "multiple"
      ? [
          remittanceSummary({
            remittance_id: "MOCK-" + date + "-2",
            remittance_date: date,
            cod_generated: "0.00",
            cod_remitted: "0.00",
          }),
        ]
      : []),
  ];
}

export async function mockRemittanceDetails(date) {
  const { scenario, entries } = await fixture(date);
  if (scenario === "missing") return [];
  const rows = entries.map(remittanceDetail);
  if (scenario === "unknown")
    rows.push(
      remittanceDetail({
        airway_bill_no: "MOCKUNKNOWN",
        order_no: "UNKNOWN",
        price: "50.00",
      })
    );
  if (rows.length && scenario === "duplicate") rows.push({ ...rows[0] });
  if (rows.length && scenario === "mismatch") rows[0].amountPaise += 100;
  if (rows.length && scenario === "partial")
    rows[0].amountPaise = Math.max(0, rows[0].amountPaise - 100);
  if (rows.length && scenario === "wrong_reference") rows[0].orderReference = "OTHER-ORDER";
  return rows;
}
