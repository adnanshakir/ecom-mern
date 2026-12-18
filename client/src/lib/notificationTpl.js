export const VAR_META = {
  discount: {
    label: "Discount %",
    placeholder: "50",
    sample: "50",
    inputMode: "numeric",
    maxLength: 3,
    hint: "Numbers only (1–100)",
    sanitize: (v) => v.replace(/\D/g, "").slice(0, 3),
    validate: (v) => {
      if (!/^\d+$/.test(v)) return "Numbers only";
      const n = Number(v);
      if (n < 1 || n > 100) return "Enter a discount between 1% and 100%";
      return "";
    },
  },
  hours: {
    label: "Hours left",
    placeholder: "6",
    sample: "6",
    inputMode: "numeric",
    maxLength: 3,
    hint: "Numbers only (1–720)",
    sanitize: (v) => v.replace(/\D/g, "").slice(0, 3),
    validate: (v) => {
      if (!/^\d+$/.test(v)) return "Numbers only";
      const n = Number(v);
      if (n < 1 || n > 720) return "Enter hours between 1 and 720";
      return "";
    },
  },
  event: {
    label: "Sale name",
    placeholder: "Diwali Sale",
    sample: "Mega Sale",
    maxLength: 40,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 40),
    validate: (v) => (v.length > 40 ? "Max 40 characters" : ""),
  },
  category: {
    label: "Category",
    placeholder: "Shirts",
    sample: "all categories",
    maxLength: 40,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 40),
    validate: (v) => (v.length > 40 ? "Max 40 characters" : ""),
  },
  endDate: {
    label: "End date",
    placeholder: "Sunday",
    sample: "Sunday",
    maxLength: 30,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 30),
    validate: (v) => (v.length > 30 ? "Max 30 characters" : ""),
  },
  amount: {
    label: "Minimum amount",
    placeholder: "999",
    sample: "999",
    inputMode: "numeric",
    maxLength: 7,
    hint: "Numbers only (₹)",
    sanitize: (v) => v.replace(/\D/g, "").slice(0, 7),
    validate: (v) => {
      if (!/^\d+$/.test(v)) return "Numbers only";
      if (Number(v) < 1) return "Amount must be at least 1";
      return "";
    },
  },
  festival: {
    label: "Festival",
    placeholder: "Diwali",
    sample: "Diwali",
    maxLength: 35,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 35),
    validate: (v) => (v.length > 35 ? "Max 35 characters" : ""),
  },
  code: {
    label: "Coupon code",
    placeholder: "FIBIO50",
    sample: "FIBIO50",
    maxLength: 24,
    hint: "Uppercase letters and numbers only",
    sanitize: (v) =>
      v
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 24),
    validate: (v) => (!/^[A-Z0-9]+$/.test(v) ? "Uppercase letters and numbers only" : ""),
  },
  tagline: {
    label: "Tagline",
    placeholder: "Wear your story",
    sample: "Wear your story",
    maxLength: 65,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 65),
    validate: (v) => (v.length > 65 ? "Max 65 characters" : ""),
  },
  name: {
    label: "Customer name",
    placeholder: "Aisha",
    sample: "Aisha",
    maxLength: 40,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 40),
  },
  product: {
    label: "Product name",
    placeholder: "Denim Jacket",
    sample: "Denim Jacket",
    maxLength: 50,
    sanitize: (v) => v.replace(/[{}]/g, "").slice(0, 50),
  },
  count: {
    label: "Item count",
    placeholder: "3",
    sample: "3",
    inputMode: "numeric",
    maxLength: 4,
    hint: "Numbers only",
    sanitize: (v) => v.replace(/\D/g, "").slice(0, 4),
    validate: (v) => {
      if (!/^\d+$/.test(v)) return "Numbers only";
      if (Number(v) < 1) return "Must be at least 1";
      return "";
    },
  },
  orderNumber: {
    label: "Order number",
    placeholder: "ORD-1001",
    sample: "ORD-1001",
    maxLength: 24,
    hint: "Uppercase letters, numbers, and -",
    sanitize: (v) =>
      v
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, "")
        .slice(0, 24),
    validate: (v) => (!/^[A-Z0-9-]+$/.test(v) ? "Uppercase letters, numbers, and - only" : ""),
  },
};

export const AUTO_VARS = ["name", "product", "count"];
export const AUTO_VAR_SAMPLES = { name: "Aisha", product: "Denim Jacket", count: "3" };

const humanize = (k) =>
  k
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());

export const varLabel = (k) => VAR_META[k]?.label || humanize(k);
export const varPlaceholder = (k) =>
  VAR_META[k]?.placeholder ? `e.g. ${VAR_META[k].placeholder}` : "";
export const varSample = (k) => VAR_META[k]?.sample || humanize(k);
export const varInputProps = (k) => ({
  inputMode: VAR_META[k]?.inputMode || "text",
  maxLength: VAR_META[k]?.maxLength || 60,
  hint: VAR_META[k]?.hint || "",
});

export const sanitizeVarValue = (k, value) => {
  const raw = typeof value === "string" ? value : value != null ? String(value) : "";
  const fn = VAR_META[k]?.sanitize;
  return fn ? fn(raw) : raw.replace(/[{}]/g, "");
};

export const validateVarValue = (k, value) => {
  const raw = typeof value === "string" ? value : value != null ? String(value) : "";
  const trimmed = raw.trim();
  if (!trimmed) return `${varLabel(k)} is required`;
  const fn = VAR_META[k]?.validate;
  return fn ? fn(trimmed) : "";
};

export const isValidHttpsUrl = (url) => {
  const trimmed = (url || "").trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

export const isValidDestinationLink = (link) => {
  const trimmed = (link || "").trim();
  if (!trimmed) return true;
  if (/^\/[^\s]*$/.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
};

export const hasMalformedPlaceholders = (...texts) =>
  texts.some((t) => /\{\{|\}\}/.test((t || "").replace(/\{\{\w+\}\}/g, "")));

export const describeFailedDelivery = (notification) => {
  const delivered = notification?.stats?.delivered;
  const count = Number.isInteger(delivered)
    ? ` Firebase accepted ${delivered} device ${delivered === 1 ? "message" : "messages"}.`
    : " Delivery to individual devices could not be confirmed.";
  return `${notification?.result?.error || "Notification delivery failed."}${count}`;
};

export const extractVars = (...tpls) => [
  ...new Set(tpls.flatMap((t) => [...(t || "").matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))),
];

// mode: "strict" keeps {{x}} when empty (used for the final text, blocks sending),
//       "label" shows [Label] (live preview), "sample" shows example values (template cards)
export const fillTpl = (tpl, vars = {}, mode = "strict") =>
  (tpl || "").replace(/\{\{(\w+)\}\}/g, (_, k) => {
    const hasProp = Boolean(vars && Object.prototype.hasOwnProperty.call(vars, k));
    const rawVal = hasProp ? vars[k] : undefined;
    const v = (typeof rawVal === "string" ? rawVal : rawVal != null ? String(rawVal) : "").trim();
    if (v) return v;
    if (mode === "sample") return varSample(k);
    if (mode === "label") return `[${varLabel(k)}]`;
    return `{{${k}}}`;
  });

const AUTO_VARS_REGEX = new RegExp(`\\{\\{(?:${AUTO_VARS.join("|")})\\}\\}`, "g");

export const hasPlaceholders = (...texts) => texts.some((t) => /\{\{/.test(t || ""));

export const hasNonAutoPlaceholders = (...texts) =>
  texts.some((t) => /\{\{/.test((t || "").replace(AUTO_VARS_REGEX, "")));

export const hasAutoPlaceholders = (...texts) =>
  texts.some((t) =>
    [...(t || "").matchAll(/\{\{(\w+)\}\}/g)].some((m) => AUTO_VARS.includes(m[1]))
  );

export const SEGMENT_OPTIONS = [
  { value: "cart", label: "Has items in cart" },
  { value: "wishlist", label: "Has items in wishlist" },
  { value: "cart_or_wishlist", label: "Has items in cart or wishlist" },
  { value: "category", label: "Interested in a category" },
  { value: "inactive_30d", label: "Not active for 30 days" },
  { value: "never_ordered", label: "Never ordered" },
  { value: "bought_before", label: "Ordered before" },
];

export const SEGMENT_LABELS = Object.fromEntries(SEGMENT_OPTIONS.map((o) => [o.value, o.label]));
export const PERSONAL_IMAGE_SEGMENTS = ["cart", "wishlist", "cart_or_wishlist", "category"];

export const AUTO_TEMPLATE_DESCRIPTIONS = {
  cart_reminder: "Sent 24–72h after items are left in cart",
  price_drop: "Sent when a product in someone's cart or wishlist gets cheaper",
};

export const TYPE_LABELS = {
  sale: "Sale",
  flash_sale: "Flash sale",
  tagline: "Tagline",
  free_shipping: "Free shipping",
  new_arrival: "New arrivals",
  festive: "Festive",
  coupon: "Coupon",
  win_back: "Win back",
  custom: "Custom",
};
export const CHANNEL_LABELS = { app: "App", web: "Website", both: "App + Website" };
export const SCREEN_LABELS = {
  home: "Home",
  product: "A product",
  category: "A category",
  orders: "My orders",
  custom: "Custom link",
};
