"use client";

import { useEffect } from "react";
import { useRecentlyViewed } from "@/hooks/storefront/useRecentlyViewed";
import { useVariantSelector } from "@/hooks/storefront/useVariantSelector";
import { ProductPresentation } from "@/components/storefront/products/ProductPresentation";
import { ProductInteractiveSection } from "@/components/storefront/products/ProductInteractiveSection";
import { ExploreProducts } from "@/components/storefront/products/ExploreProducts";
import { RecentlyViewedProducts } from "@/components/storefront/products/RecentlyViewedProducts";
import { Breadcrumbs } from "@/components/storefront/layout/Breadcrumbs";

export function ProductPageClient({
  product,
  initialVariantId,
  breadcrumbs,
  details,
  reviews,
  relatedProducts,
}) {
  const { addRecentlyViewed } = useRecentlyViewed();
  const variantSelector = useVariantSelector(product, initialVariantId);

  // Save product to recently viewed list whenever product loads
  useEffect(() => {
    if (product) {
      addRecentlyViewed(product);
    }
  }, [product, addRecentlyViewed]);

  return (
    <div className="mx-auto max-w-[1600px] w-full min-w-0 px-4 py-6 sm:px-6 lg:px-8 space-y-12">
      <Breadcrumbs items={breadcrumbs} />

      <ProductPresentation product={product} variantSelector={variantSelector}>
        <ProductInteractiveSection product={product} variantSelectorProps={variantSelector}>
          {details}
        </ProductInteractiveSection>
      </ProductPresentation>

      {/* Product Reviews Section */}
      {reviews}

      {/* Section 1: You May Also Like */}
      {relatedProducts}

      {/* Section 2: Recently Viewed Products (Scroll Row) */}
      <RecentlyViewedProducts currentProductId={product._id} />

      {/* Section 3: Explore Other Products */}
      <ExploreProducts excludeProductId={product._id} excludeCategoryId={product.category?._id} />
    </div>
  );
}
