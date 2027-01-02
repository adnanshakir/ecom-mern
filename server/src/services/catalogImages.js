const normal = (value) => value?.trim().toLowerCase();
const validImages = (images) => (images ?? []).filter(({ url }) => Boolean(url));

export function resolveVariantImages(product, variant) {
  const overrides = validImages(variant?.images);
  if (overrides.length) return overrides;
  const shared = (product?.attributeGalleries ?? []).filter(
    (gallery) =>
      gallery.images?.some(({ url }) => Boolean(url)) &&
      variant?.options?.some(
        ({ name, value }) =>
          normal(name) === normal(gallery.name) && normal(value) === normal(gallery.value)
      )
  );
  const match = shared.find(({ name }) => /colou?r/i.test(name)) ?? shared[0];
  if (match) return validImages(match.images);
  return validImages(product?.images).sort(
    (left, right) => (left.position ?? 0) - (right.position ?? 0)
  );
}

export function productGallery(product, variants) {
  const images = resolveVariantImages(product);
  if (images.length) return images;
  for (const variant of variants) {
    const fallback = resolveVariantImages(product, variant);
    if (fallback.length) return fallback;
  }
  return [];
}
