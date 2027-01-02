"use client";

import Link from "next/link";
import { ImageIcon, Heart, Loader2, ShoppingCart, Check } from "lucide-react";
import { useSelector } from "react-redux";
import { toast } from "sonner";
import { getDisplayPrice } from "@/lib/productPrice";
import { formatPrice } from "@/lib/formatCurrency";
import { cn } from "@/lib/utils";
import { useWishlist } from "@/hooks/storefront/useWishlist";
import { useCart } from "@/hooks/storefront/useCart";
import { StorefrontImage } from "@/components/storefront/layout/StorefrontImage";
import { productPath } from "@/lib/storefrontQuery";

/**
 * ProductCard
 *
 * @param {object}  product          – Product object with variants, images, etc.
 * @param {boolean} showCartOnHover  – When true the Add-to-Cart button only
 *                                     appears on hover (catalog / search pages).
 *                                     When false it is always visible (homepage).
 */
export function ProductCard({ product, showCartOnHover = false, heading: Heading = "h3" }) {
  const thumbnail = product.images?.[0]?.url;

  // ----- Wishlist -----
  const sessionPending = useSelector(
    ({ customerAuth }) => !["authenticated", "unauthenticated"].includes(customerAuth.status)
  );
  const { isWishlisted, isPending: isWishlistPending, toggle } = useWishlist(product._id);

  // ----- Cart -----
  const { items, addItem, isVariantPending: isCartPending } = useCart();

  // Price and add the same purchasable SKU, including wholesale minimums.
  const available = product.variants?.filter((v) => v.stock >= (v.minPurchaseQuantity ?? 1));
  const inStock = Boolean(available?.length);
  const defaultVariant = [...(inStock ? available : (product.variants ?? []))].sort(
    (a, b) => (a.salePrice ?? a.price) - (b.salePrice ?? b.price)
  )[0];
  const minimum = defaultVariant?.minPurchaseQuantity ?? 1;
  const price = defaultVariant ? getDisplayPrice([defaultVariant]) : 0;
  const variantId = defaultVariant?._id;
  const isAddingToCart = variantId ? isCartPending(variantId) : false;
  const isAlreadyInCart = variantId
    ? items.some(
        (item) =>
          item.variantId === variantId ||
          item.variant === variantId ||
          item.variant?._id === variantId
      )
    : false;

  // Discount badge
  const discountedVariant =
    defaultVariant?.salePrice != null && defaultVariant.salePrice < defaultVariant.price
      ? defaultVariant
      : null;
  const discountPercent = discountedVariant
    ? Math.round((1 - discountedVariant.salePrice / discountedVariant.price) * 100)
    : null;

  const handleWishlist = (e) => {
    e.preventDefault();
    toggle({
      _id: product._id,
      name: product.name,
      slug: product.slug,
      images: product.images,
      variants: product.variants,
      brand: product.brand,
      category: product.category,
    });
    toast.success(isWishlisted ? "Removed from wishlist" : "Added to wishlist");
  };

  const handleAddToCart = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!inStock || !variantId) {
      toast.error("This product is currently out of stock.");
      return;
    }
    if (isAlreadyInCart) {
      toast.info("Already in your cart.");
      return;
    }
    const result = await addItem(variantId, minimum);
    if (result?.error || result.payload?.cancelled) return;
    toast.success(`${product.name} added to cart`);
  };

  return (
    <div className="group relative flex h-full min-w-0 flex-col rounded-lg border overflow-hidden bg-card transition-all duration-200 hover:shadow-md">
      <div>
        {/* Image Container with overflow-hidden to keep zoom inside container */}
        <div className="relative aspect-square w-full overflow-hidden bg-muted">
          {thumbnail ? (
            <StorefrontImage
              src={thumbnail}
              alt={product.images?.[0]?.altText || product.name}
              fill
              sizes="(max-width: 639px) 50vw, (max-width: 1023px) 33vw, (max-width: 1279px) 25vw, 20vw"
              loading="lazy"
              className={cn(
                "size-full object-cover object-center transition-transform duration-500 ease-out group-hover:scale-105",
                !inStock && "opacity-50"
              )}
            />
          ) : (
            <div className="flex size-full items-center justify-center">
              <ImageIcon className="size-8 text-muted-foreground" />
            </div>
          )}

          {/* Discount badge */}
          {discountPercent && (
            <span className="absolute left-2 top-2 rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white shadow-sm">
              -{discountPercent}%
            </span>
          )}

          {/* Out of stock overlay */}
          {!inStock && (
            <div className="absolute inset-0 flex items-center justify-center bg-background/60">
              <span className="rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-600 dark:bg-red-950/60 dark:text-red-400">
                Out of stock
              </span>
            </div>
          )}

          {/* Hover-only Add to Cart button (catalog / search pages) */}
          {showCartOnHover && inStock && (
            <button
              type="button"
              onClick={handleAddToCart}
              aria-busy={isAddingToCart}
              disabled={sessionPending || isAddingToCart}
              className={cn(
                "absolute bottom-0 left-0 right-0 z-20 flex items-center justify-center gap-1.5 py-2.5 text-xs font-bold uppercase tracking-wide transition-all duration-200",
                "sm:translate-y-full sm:opacity-0 sm:group-hover:translate-y-0 sm:group-hover:opacity-100 sm:group-focus-within:translate-y-0 sm:group-focus-within:opacity-100",
                isAlreadyInCart
                  ? "bg-emerald-500 text-white"
                  : "bg-red-500 text-white hover:bg-red-600"
              )}
            >
              {isAddingToCart ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : isAlreadyInCart ? (
                <>
                  <Check className="size-3.5" />
                  <span>In Cart</span>
                </>
              ) : (
                <>
                  <ShoppingCart className="size-3.5" />
                  <span>{minimum > 1 ? `Add ${minimum} to Cart` : "Add to Cart"}</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Product info */}
        <div className="grid min-w-0 grid-cols-1 gap-1 p-3">
          <Heading className="line-clamp-1 text-sm font-medium">
            <Link
              href={productPath(product)}
              prefetch={false}
              className="after:absolute after:inset-0 after:z-10"
            >
              {product.name}
            </Link>
          </Heading>

          <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
            {discountedVariant ? (
              <>
                <span className="text-base font-bold text-red-600">
                  {formatPrice(discountedVariant.salePrice)}
                </span>
                <span className="text-xs text-muted-foreground line-through">
                  {formatPrice(discountedVariant.price)}
                </span>
                <span className="hidden sm:inline-flex rounded-sm bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-600 dark:bg-red-950/60 dark:text-red-400">
                  {discountPercent}% OFF
                </span>
              </>
            ) : (
              <span className="text-base font-bold">{formatPrice(price)}</span>
            )}
          </div>
        </div>
      </div>

      {/* Always-visible Add to Cart button (homepage / non-hover mode) */}
      {!showCartOnHover && inStock && (
        <div className="mt-auto px-3 pb-3 pt-0">
          <button
            type="button"
            onClick={handleAddToCart}
            aria-busy={isAddingToCart}
            disabled={sessionPending || isAddingToCart}
            className={cn(
              "relative z-20 flex h-10 w-full items-center justify-center gap-1 rounded-lg px-1 text-xs font-bold uppercase tracking-wide transition-colors duration-200",
              isAlreadyInCart
                ? "bg-emerald-500 text-white"
                : "bg-red-500 text-white hover:bg-red-600"
            )}
          >
            {isAddingToCart ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : isAlreadyInCart ? (
              <>
                <Check className="size-3.5" />
                <span>In Cart!</span>
              </>
            ) : (
              <>
                <ShoppingCart className="size-3.5" />
                <span>{minimum > 1 ? `Add ${minimum} to Cart` : "Add to Cart"}</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Wishlist button */}
      <button
        title={isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
        disabled={sessionPending || isWishlistPending}
        className={cn(
          "absolute right-2 top-2 z-20 flex size-7 items-center justify-center rounded-full bg-background/90 shadow-sm transition-opacity",
          isWishlisted
            ? "opacity-100"
            : "sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
        )}
        onClick={handleWishlist}
      >
        {isWishlistPending ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Heart className={cn("size-4", isWishlisted && "fill-current text-rose-500")} />
        )}
      </button>
    </div>
  );
}
