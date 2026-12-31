import { ProductGallery } from "./ProductGallery";

export function ProductPresentation({ product, variantSelector, preview = false, children }) {
  const { galleryVariant } = variantSelector;
  return (
    <div className="grid min-w-0 items-start gap-6 md:grid-cols-2 lg:gap-10">
      <ProductGallery
        key={galleryVariant?._id ?? product._id}
        productName={product.name || "Untitled product"}
        productImages={product.images}
        variantImages={galleryVariant?.images}
        allowFullscreen={!preview}
      />
      <div className="grid min-w-0 gap-4 sm:gap-5">{children}</div>
    </div>
  );
}
