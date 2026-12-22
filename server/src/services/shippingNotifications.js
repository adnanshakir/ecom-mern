import { config } from "../config/config.js";
import { sendTemplateToCustomer } from "./notificationService.js";

export function notifyShippingCustomer(order, template) {
  if (!order || config.isTest) return;
  void sendTemplateToCustomer(template, order.customer, {
    orderNumber: order.orderNumber,
    link: "/account/orders/" + order._id,
  }).catch(() => console.warn("Shipping notification unavailable"));
}
