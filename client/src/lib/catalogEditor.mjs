export const combinationKey = (options) =>
  JSON.stringify(
    options.map(({ name, value }) => [name.trim().toLowerCase(), value.trim().toLowerCase()]).sort()
  );

export function newSku(options = []) {
  const suffix = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(5)), (byte) =>
    byte.toString(16).padStart(2, "0")
  )
    .join("")
    .toUpperCase();
  const labels = options
    .slice(0, 2)
    .map(({ value }) =>
      value
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 6)
    )
    .filter(Boolean);
  return ["FB", ...labels, suffix].join("-");
}

export const variationDefaults = {
  price: "",
  salePrice: "",
  costPrice: "",
  openingStock: 0,
  lowStockThreshold: 5,
  minPurchaseQuantity: 1,
  maxPurchaseQuantity: "",
};

export function generateCombinations(attributes) {
  const types = attributes.map(({ name, values }) => ({
    name: name.trim(),
    values: values
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  }));
  if (!types.length || types.some(({ name, values }) => !name || !values.length)) {
    throw new Error("Add a name and at least one value for every attribute.");
  }
  const unique = (values) =>
    new Set(values.map((value) => value.toLowerCase())).size === values.length;
  if (!unique(types.map(({ name }) => name)) || types.some(({ values }) => !unique(values))) {
    throw new Error("Attribute names and values must be unique.");
  }
  if (types.reduce((count, { values }) => count * values.length, 1) > 100) {
    throw new Error("Use at most 100 combinations per product.");
  }
  const combinations = types.reduce(
    (rows, { name, values }) =>
      rows.flatMap((row) => values.map((value) => [...row, { name, value }])),
    [[]]
  );
  return { types, combinations };
}

export const slugFromTitle = (name) =>
  name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function priceMetrics(mrp, selling, cost) {
  if (mrp === "") return {};
  const list = Math.round(Number(mrp) * 100);
  const sell = selling === "" ? list : Math.round(Number(selling) * 100);
  const profit = cost === "" ? null : sell - Math.round(Number(cost) * 100);
  return {
    discount: list > 0 ? ((list - sell) * 100) / list : 0,
    profit: profit == null ? null : profit / 100,
    margin: profit != null && sell > 0 ? (profit * 100) / sell : null,
  };
}
