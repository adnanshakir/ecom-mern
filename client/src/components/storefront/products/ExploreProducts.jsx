"use client";

import { usePublicProducts } from "@/hooks/storefront/usePublicProducts";
import { ProductCard } from "@/components/storefront/products/ProductCard";
import { ProductCardSkeleton } from "@/components/storefront/products/ProductCardSkeleton";

export function ExploreProducts({ excludeProductId, excludeCategoryId, initialData, skip = 0 }) {
  const { products, loading } = usePublicProducts({ limit: 80 }, initialData);
  const otherProducts = products.filter((product) => product._id !== excludeProductId);
  const otherCategories = otherProducts.filter(
    (product) => product.category?._id !== excludeCategoryId
  );
  const pool = otherCategories.length >= 4 ? otherCategories : otherProducts;
  const displayProducts = pool.slice(pool.length > skip ? skip : 0).slice(0, 20);

  if (!loading && displayProducts.length === 0) return null;

  return (
    <div className="space-y-4 pt-8 border-t w-full min-w-0">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">Explore</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Discover trending wholesale items from across our full catalog.
        </p>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 sm:gap-6">
          {Array.from({ length: 15 }).map((_, idx) => (
            <ProductCardSkeleton key={idx} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 sm:gap-6">
          {displayProducts.map((product) => (
            <ProductCard key={product._id} product={product} />
          ))}
        </div>
      )}
    </div>
  );
}
