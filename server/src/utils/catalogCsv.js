export const catalogCsvHeaders = [
  "Title",
  "URL handle",
  "Description",
  "Vendor",
  "Product category",
  "SKU",
  "Barcode",
  ...Array.from({ length: 4 }, (_, index) => [
    `Option${index + 1} name`,
    `Option${index + 1} value`,
  ]).flat(),
  "MRP",
  "Selling price",
  "Cost price",
  "Inventory quantity",
  "Low-stock threshold",
  "Minimum quantity",
  "Maximum quantity",
  "HSN code",
  "GST rate (%)",
  "Variant active",
  "Packed weight",
  "Packed weight unit",
  "Packed length (cm)",
  "Packed width (cm)",
  "Packed height (cm)",
  "Shared packed weight",
  "Shared weight unit",
  "Shared length (cm)",
  "Shared width (cm)",
  "Shared height (cm)",
  "Payment policy",
  "Shipping policy",
  "Return policy",
  "Return types",
  "Return window (days)",
  "Return reasons",
  "Key features",
  "Product dimensions",
  "Product Image URL",
  "Variant Image URL",
  "Product gallery",
  "Variant gallery",
  "SEO Title",
  "SEO Description",
  "SEO Keywords",
  "Catalog status",
  "Featured",
];

export const csvCell = (value) => {
  const text = String(value ?? "");
  const safe = typeof value === "string" && /^[\s\uFEFF]*[=+@-]/.test(text) ? "'" + text : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

export const productCsvLine = (row) =>
  catalogCsvHeaders.map((column) => csvCell(row[column])).join(",") + "\r\n";

const gallery = (name) =>
  JSON.stringify(
    ["front", "back"].map((side) => "https://images.example.com/" + name + "-" + side + ".jpg")
  );
export const catalogExamples = [
  {
    Title: "Pencil",
    "URL handle": "pencil",
    Vendor: "School Supply",
    "Product category": "Stationery",
    SKU: "PENCIL-HB",
    MRP: 10,
    "Inventory quantity": 24,
    "Return policy": "disabled",
  },
  ...["Grey", "Blue"].map((color, i) => ({
    ...(!i && {
      Title: "Wireless mouse",
      Vendor: "Desk Supply",
      "Product category": "Electronics > Mice",
      "Shared packed weight": 160,
      "Shared weight unit": "g",
      "Shared length (cm)": 12,
      "Shared width (cm)": 8,
      "Shared height (cm)": 5,
      "Product gallery": gallery("mouse"),
    }),
    "URL handle": "wireless-mouse",
    SKU: "MOUSE-" + color.toUpperCase(),
    "Option1 name": "Colour",
    "Option1 value": color,
    MRP: 799,
    "Variant gallery": gallery("mouse-" + color.toLowerCase()),
  })),
  ...["32", "36"].map((size, i) => ({
    ...(!i && { Title: "Jeans", Vendor: "Denim Supply", "Product category": "Apparel > Jeans" }),
    "URL handle": "jeans",
    SKU: "JEANS-" + size,
    "Option1 name": "Size",
    "Option1 value": size,
    MRP: 1499,
    "Packed weight": i ? 750 : 650,
    "Packed weight unit": "g",
    "Packed length (cm)": 32,
    "Packed width (cm)": 24,
    "Packed height (cm)": i ? 7 : 5,
  })),
];
