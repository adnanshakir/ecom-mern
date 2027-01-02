const optionKey = (name) =>
  name
    .trim()
    .toLowerCase()
    .replace(/^colour$/, "color");

export function primaryImage(images) {
  for (const image of images ?? []) {
    const url = typeof image === "string" ? image : image?.url;
    if (url) return url;
  }
  return null;
}

export function variantPrice(variant) {
  const price = variant?.price;
  if (!Number.isFinite(price) || price < 0) return { price: null, mrp: null };
  const sale = variant.salePrice;
  return Number.isFinite(sale) && sale >= 0 && sale < price
    ? { price: sale, mrp: price }
    : { price, mrp: null };
}

export function purchaseLimits(variant) {
  return {
    minimum: variant?.minPurchaseQuantity ?? 1,
    maximum: Math.min(variant?.stock ?? 0, variant?.maxPurchaseQuantity ?? Infinity),
  };
}

export function isPurchasable(variant) {
  const { minimum, maximum } = purchaseLimits(variant);
  return variant?.isActive !== false && maximum >= minimum && variantPrice(variant).price !== null;
}

export function getVariantIndex(rows = [], optionTypes = []) {
  const variants = rows
    .filter((variant) => variant.isActive !== false)
    .map((variant) => ({
      variant,
      options: Object.fromEntries(
        (variant.options ?? [])
          .filter(({ name, value }) => name?.trim() && value?.trim())
          .map(({ name, value }) => [optionKey(name), value])
      ),
    }));

  const byName = new Map();
  const addGroup = (name) => {
    const key = optionKey(name);
    if (key && !byName.has(key)) byName.set(key, { key, name, values: new Map() });
    return byName.get(key);
  };
  for (const { name, values } of optionTypes ?? []) {
    if (!name?.trim()) continue;
    const group = addGroup(name);
    for (const value of values ?? []) group.values.set(value, []);
  }
  for (const entry of variants) {
    for (const { name, value } of entry.variant.options ?? []) {
      if (!name?.trim() || !value?.trim()) continue;
      const group = addGroup(name);
      if (!group.values.has(value)) group.values.set(value, []);
      group.values.get(value).push(entry);
    }
  }
  const groups = [...byName.values()].filter(({ values }) =>
    [...values.values()].some((candidates) => candidates.length)
  );
  const signature = (options) => JSON.stringify(groups.map(({ key }) => options[key]));
  const byCombination = new Map();
  for (const entry of variants) {
    const key = signature(entry.options);
    if (!byCombination.has(key)) byCombination.set(key, entry);
  }

  // An image-based attribute varies images while the remaining attributes stay fixed.
  const visualGroup = (
    groups.find(({ key }) => key === "color") ??
    groups.find(({ key }) => {
      const matches = new Map();
      for (const { variant, options } of variants) {
        const image = primaryImage(variant.images);
        if (!image || !options[key]) continue;
        const rest = signature({ ...options, [key]: undefined });
        const previous = matches.get(rest);
        if (previous && previous.value !== options[key] && previous.image !== image) return true;
        matches.set(rest, { value: options[key], image });
      }
      return false;
    })
  )?.key;

  return {
    groups,
    variants,
    visualGroup,
    find: (options) => byCombination.get(signature(options)),
  };
}

export function wishlistChoice(variants = [], selectedVariantId) {
  if (selectedVariantId) return variants.find((v) => v._id === selectedVariantId);
  return (
    variants
      .filter(isPurchasable)
      .sort((a, b) => variantPrice(a).price - variantPrice(b).price)[0] ?? variants[0]
  );
}
