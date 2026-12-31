import NotificationTemplate from "../models/admin/notificationTemplate.model.js";

const TEMPLATES = [
  {
    key: "sale",
    name: "Sale",
    type: "sale",
    channel: "both",
    titleTpl: "🔥 {{event}} is live!",
    bodyTpl: "Up to {{discount}}% off on {{category}}. Ends {{endDate}}.",
  },
  {
    key: "flash_sale",
    name: "Flash Sale",
    type: "flash_sale",
    channel: "both",
    titleTpl: "⚡ Flash Sale: {{discount}}% off",
    bodyTpl: "Only for the next {{hours}} hours. Grab it now!",
  },
  {
    key: "tagline",
    name: "Store Tagline (ticker)",
    type: "tagline",
    channel: "web",
    titleTpl: "{{tagline}}",
    bodyTpl: "",
  },
  {
    key: "free_shipping",
    name: "Free Shipping",
    type: "free_shipping",
    channel: "both",
    titleTpl: "🚚 Free shipping on orders above ₹{{amount}}",
    bodyTpl: "",
  },
  {
    key: "new_arrival",
    name: "New Arrivals",
    type: "new_arrival",
    channel: "both",
    titleTpl: "✨ New arrivals just dropped",
    bodyTpl: "Check out the latest in {{category}}.",
  },
  {
    key: "festive",
    name: "Festive Greeting",
    type: "festive",
    channel: "both",
    titleTpl: "🎊 Happy {{festival}}!",
    bodyTpl: "Celebrate with {{discount}}% off sitewide. Use code {{code}}.",
  },
  {
    key: "coupon",
    name: "Coupon Code",
    type: "coupon",
    channel: "both",
    titleTpl: "🎟️ Use code {{code}}",
    bodyTpl: "Get {{discount}}% off. Valid till {{endDate}}.",
  },
  {
    key: "win_back",
    name: "We Miss You",
    type: "win_back",
    channel: "app",
    titleTpl: "We miss you 💛",
    bodyTpl: "Come back and get {{discount}}% off with code {{code}}.",
  },
  // auto-fired by backend
  {
    key: "restock",
    name: "Wishlist Item Back In Stock",
    type: "custom",
    channel: "app",
    auto: true,
    titleTpl: "🎉 {{product}} is back in stock!",
    bodyTpl: "It's in your wishlist. Grab it before it's gone again.",
  },
  {
    key: "order_shipped",
    name: "Order Shipped",
    type: "custom",
    channel: "app",
    auto: true,
    titleTpl: "📦 Your order is on the way",
    bodyTpl: "Order {{orderNumber}} has been shipped.",
  },
  {
    key: "order_delivered",
    name: "Order Delivered",
    type: "custom",
    channel: "app",
    auto: true,
    titleTpl: "✅ Order delivered",
    bodyTpl: "Order {{orderNumber}} was delivered. Enjoy!",
  },
  {
    key: "cart_reminder",
    name: "Abandoned Cart Reminder",
    type: "custom",
    channel: "app",
    auto: true,
    enabled: false,
    titleTpl: "Still thinking it over? 🛒",
    bodyTpl: "{{product}}{{more}} is waiting in your cart.",
  },
  {
    key: "price_drop",
    name: "Price Drop",
    type: "custom",
    channel: "app",
    auto: true,
    enabled: false,
    titleTpl: "📉 Price drop: {{product}}",
    bodyTpl: "Now ₹{{price}} (was ₹{{oldPrice}}). Grab it before it changes.",
  },
  ...[
    [
      "delivery_unsuccessful",
      "Delivery could not be completed",
      "Check tracking for the next update.",
    ],
    [
      "reattempt_confirmed",
      "Another delivery attempt has been requested",
      "Check tracking for the next update.",
    ],
    ["return_started", "Your package is returning to the seller", "Check your order for updates."],
    [
      "return_carrier_delivered",
      "Your package arrived at the seller",
      "The seller will confirm receipt.",
    ],
    ["return_received", "The seller received your return", "Check your order for payment updates."],
    ["cancellation_completed", "Order cancelled", "Cancellation is complete."],
    ["refund_completed", "Refund processed", "Check your order for refund details."],
  ].map(([key, title, body]) => ({
    key,
    name: title,
    type: "custom",
    channel: "app",
    auto: true,
    titleTpl: title,
    bodyTpl: "Order {{orderNumber}}. " + body,
  })),
  ...[
    ["approved", "Returns request approved"],
    ["rejected", "Returns request reviewed"],
    ["pickup_scheduled", "Return pickup scheduled"],
    ["refunded", "Returns refund confirmed"],
    ["replacement_shipped", "Replacement shipped"],
  ].map(([status, title]) => ({
    key: "post_delivery_" + status,
    name: title,
    type: "custom",
    channel: "app",
    auto: true,
    titleTpl: title,
    bodyTpl: "Open request {{requestNumber}} for details.",
  })),
];

export async function seedNotificationTemplates() {
  for (const t of TEMPLATES) {
    await NotificationTemplate.updateOne(
      { key: t.key },
      { $setOnInsert: { ...t, isSystem: true } },
      { upsert: true }
    );
  }
}

export default { seedNotificationTemplates };
