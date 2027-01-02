import test from "node:test";
import assert from "node:assert/strict";
import {
  customerRefundNotice,
  refundLabel,
  refundDelayMessage,
} from "../src/lib/cancellationRefund.mjs";

test("shows the delay notice only after cancellation was recorded", () => {
  const order = { orderStatus: "placed", cancellationRefundStatus: "failed" };
  assert.doesNotMatch(refundDelayMessage, /your cancellation request/i);
  assert.equal(customerRefundNotice(order), null);
  assert.equal(
    customerRefundNotice({ ...order, shippingCancellationRequested: true }),
    refundDelayMessage
  );
  assert.equal(customerRefundNotice({ ...order, orderStatus: "cancelled" }), refundDelayMessage);
  assert.equal(
    customerRefundNotice({
      ...order,
      orderStatus: "cancelled",
      cancellationRefundStatus: "processing",
    }),
    null
  );
});

test("reserves the balance explanation for admins", () => {
  const reason = "REFUND_INSUFFICIENT_BALANCE";
  assert.equal(refundLabel("failed", reason), "Refund delayed");
  assert.equal(
    refundLabel("failed", reason, true),
    "Refund failed — insufficient Razorpay balance"
  );
  assert.equal(refundLabel("processing"), "Refund in progress");
  assert.equal(refundLabel("processed"), "Refund completed");
});
