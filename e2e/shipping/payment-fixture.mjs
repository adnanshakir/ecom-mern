import { createHmac } from "node:crypto";

export const gatewayEnv = {
  RAZORPAY_MODE: "test",
  RAZORPAY_KEY_ID: "rzp_test_shipping_fixture",
  RAZORPAY_KEY_SECRET: "shipping-fixture-secret",
  RAZORPAY_WEBHOOK_SECRET: "shipping-fixture-webhook",
};

export function paymentFixture() {
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map();
  let refundRequests = 0;
  let refundsFunded = true;
  const json = (value, status = 200) => Response.json(value, { status });

  return {
    clear() {
      orders.clear();
      payments.clear();
      refunds.clear();
      refundRequests = 0;
      refundsFunded = true;
    },
    setRefundsFunded(funded) {
      refundsFunded = funded;
    },
    get refundRequests() {
      return refundRequests;
    },
    capture(orderId) {
      const order = orders.get(orderId);
      if (!order) throw new Error("Missing gateway fixture order");
      const payment = {
        id: "pay_" + orderId.slice(6),
        order_id: orderId,
        amount: order.amount,
        currency: "INR",
        status: "captured",
        captured: true,
        amount_refunded: 0,
      };
      payments.set(payment.id, payment);
      return payment;
    },
    webhook(event, entity) {
      const type = event.split(".")[0];
      const data = JSON.stringify({ event, payload: { [type]: { entity } } });
      return {
        data,
        headers: {
          "Content-Type": "application/json",
          "X-Razorpay-Signature": createHmac("sha256", gatewayEnv.RAZORPAY_WEBHOOK_SECRET)
            .update(data)
            .digest("hex"),
        },
      };
    },
    async fetch(input, options = {}) {
      const url = new URL(input);
      const auth = Buffer.from(
        gatewayEnv.RAZORPAY_KEY_ID + ":" + gatewayEnv.RAZORPAY_KEY_SECRET
      ).toString("base64");
      if (
        url.origin !== "https://api.razorpay.com" ||
        new Headers(options.headers).get("authorization") !== "Basic " + auth
      ) {
        throw new Error("Unexpected outbound HTTP request in shipping tests");
      }
      const [, version, collection, id, action] = url.pathname.split("/");
      const method = options.method ?? "GET";
      if (version === "v1" && collection === "orders" && !id && method === "POST") {
        const order = { ...JSON.parse(options.body), id: "order_fixture" + (orders.size + 1) };
        orders.set(order.id, order);
        return json(order);
      }
      const payment = collection === "payments" && payments.get(id);
      if (version === "v1" && payment) {
        if (!action && method === "GET") return json(payment);
        if (action === "refunds" && method === "GET") {
          return json({ items: refunds.has(id) ? [refunds.get(id)] : [] });
        }
        if (action === "refund" && method === "POST") {
          refundRequests += 1;
          if (!refundsFunded)
            return json(
              {
                error: {
                  code: "BAD_REQUEST_ERROR",
                  reason: "insufficient_balance",
                  description: "Insufficient balance for refund",
                },
              },
              400
            );
          const { amount } = JSON.parse(options.body);
          const refund = { id: "rfnd_" + id.slice(4), amount, payment_id: id, status: "processed" };
          refunds.set(id, refund);
          payment.amount_refunded = amount;
          return json(refund);
        }
      }
      throw new Error(`Unhandled Razorpay fixture request: ${method} ${url.pathname}`);
    },
  };
}
