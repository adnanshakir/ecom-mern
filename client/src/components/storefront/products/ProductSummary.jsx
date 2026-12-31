import { formatPrice } from "@/lib/formatCurrency";
import { isPurchasable, variantPrice } from "@/lib/productVariants.mjs";
import { cn } from "@/lib/utils";
import { VariantSelector } from "./VariantSelector";

export function ProductSummary({ product, variantSelector, preview = false, skuAction }) {
  const { selectedVariant, options } = variantSelector;
  const { price, mrp } = variantPrice(selectedVariant);
  const inStock = isPurchasable(selectedVariant);
  const discount = mrp === null ? 0 : Math.round((1 - price / mrp) * 100);
  const sku = selectedVariant?.sku || (selectedVariant && product.sku);
  const Title = preview ? "h3" : "h1";

  return (
    <>
      <div className="space-y-1">
        <Title className="text-2xl font-bold tracking-tight wrap-anywhere sm:text-3xl">
          {product.name || "Untitled product"}
        </Title>
        {product.brand?.name && (
          <p className="text-sm text-muted-foreground">
            by <span className="font-semibold text-primary">{product.brand.name}</span>
          </p>
        )}
      </div>
      {sku && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>SKU</span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-semibold wrap-anywhere text-foreground">
            {sku}
          </code>
          {skuAction}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 tabular-nums" aria-live="polite">
        {price === null ? (
          <span className="text-sm text-muted-foreground">
            {selectedVariant || !options.length ? "Price unavailable" : "Combination unavailable"}
          </span>
        ) : (
          <span className="text-2xl font-bold tracking-tight sm:text-3xl">
            {formatPrice(price)}
          </span>
        )}
        {mrp !== null && <s className="text-muted-foreground">MRP {formatPrice(mrp)}</s>}
        {discount > 0 && (
          <span className="rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            {discount}% off
          </span>
        )}
        {selectedVariant && (
          <span
            className={cn(
              "ml-auto rounded-md px-2.5 py-1 text-xs font-semibold",
              inStock
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "bg-destructive/10 text-destructive"
            )}
          >
            {inStock ? "In stock" : "Out of stock"}
          </span>
        )}
      </div>
      <VariantSelector {...variantSelector} />
    </>
  );
}
