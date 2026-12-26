import { carrierTimestamp } from "../../utils/shippingDates.js";

export function paise(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] || "").padEnd(2, "0"));
  if (magnitude > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(match[1] ? -magnitude : magnitude);
}

export const remittanceSummary = (row) => ({
  remittanceId: String(row.remittance_id ?? "").trim(),
  reportedDate: row.remittance_date ?? null,
  codGeneratedPaise: paise(row.cod_generated),
  billAdjustedPaise: paise(row.bill_adjusted),
  refundAdjustedPaise: paise(row.refund_adjusted),
  transactionChargesPaise: paise(row.transaction_charges),
  transactionGstChargesPaise: paise(row.transaction_gst_charges),
  walletAmountPaise: paise(row.wallet_amount),
  advanceHoldPaise: paise(row.advance_hold),
  codRemittedPaise: paise(row.cod_remitted),
});

export const remittanceDetail = (row) => ({
  awb: String(row.airway_bill_no ?? "").trim(),
  orderReference: String(row.order_no ?? "").trim(),
  amountPaise: paise(row.price),
  deliveredAt: carrierTimestamp(row.delivered_date),
});
