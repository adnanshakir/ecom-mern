export function activationTarget(field, variantId) {
  if (field === "weight" || field === "dimensionsCm")
    return variantId != null ? `shipping-${variantId}` : "shipping-heading";
  if (variantId != null) return `variant-${variantId}-${field}`;
  return (
    {
      description: "product-description",
      category: "product-category",
      brand: "product-brand",
      images: "product-gallery",
      variants: "variant-heading",
    }[field] ?? "publication-heading"
  );
}
