"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import Link from "next/link";
import {
  BadgeIndianRupee,
  Clock3,
  Loader2,
  ShieldCheck,
  Star,
  Trash2,
  ShoppingBag,
  Plus,
  Minus,
} from "lucide-react";

import { useCart } from "@/hooks/storefront/useCart";
import { formatPrice } from "@/lib/formatCurrency";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { loadGuestCart, refreshCustomerCart } from "@/redux/slices/cartSlice";

export function CartView() {
  const router = useRouter();
  const dispatch = useDispatch();
  const authStatus = useSelector((state) => state.customerAuth.status);
  const authReady = useSelector((state) => state.customerAuth.authReady);

  const {
    items,
    count,
    pricing,
    status,
    error,
    refresh,
    mergeBlocked,
    retryGuestMerge,
    updateItem,
    removeItem,
    clear,
    isPending,
  } = useCart();

  const isAuthenticated = authStatus === "authenticated";

  useEffect(() => {
    if (!authReady || authStatus === "loading") return;
    const refreshOnFocus = () =>
      dispatch(isAuthenticated ? refreshCustomerCart() : loadGuestCart());
    refreshOnFocus();
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [authReady, authStatus, dispatch, isAuthenticated]);

  if (!authReady || authStatus === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 py-32 text-muted-foreground">
        <Loader2 className="size-5 animate-spin text-[#033936]" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Your Cart</h1>
        {count > 0 && (
          <button
            onClick={() => clear()}
            className="text-xs text-muted-foreground hover:text-destructive transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {isAuthenticated && mergeBlocked && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          <span>Make room in your saved cart, then retry adding your guest items.</span>
          <Button variant="outline" onClick={retryGuestMerge}>
            Retry guest cart merge
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>{error}</span>
          <Button variant="outline" onClick={refresh}>
            Refresh cart
          </Button>
        </div>
      )}
      {status === "loading" && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-20 text-muted-foreground">
          <Loader2 className="size-5 animate-spin text-[#033936]" />
          Loading cart…
        </div>
      ) : items.length === 0 && status !== "failed" ? (
        <div className="flex flex-col items-center gap-4 py-24 text-center">
          <ShoppingBag className="size-12 text-muted-foreground/40" />
          <div>
            <p className="font-medium">Your cart is empty</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Browse products and add something you like.
            </p>
          </div>
          <Button asChild variant="outline">
            <Link href="/">Continue shopping</Link>
          </Button>
        </div>
      ) : items.length > 0 ? (
        <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
          <div className="grid gap-0 divide-y divide-border rounded-lg border">
            {items.map((item) => {
              const variant = item.variant;
              const product = variant?.product;
              const hasSale = item.listLineTotal > item.lineTotal;
              const thumbnail = variant?.images?.[0]?.url || product?.images?.[0]?.url;
              const pending = isPending(item.variantId);

              return (
                <div
                  key={item._id || item.variantId}
                  className="flex gap-4 p-4 transition-opacity"
                  style={{ opacity: pending ? 0.6 : 1 }}
                >
                  <div className="shrink-0">
                    <div className="size-20 overflow-hidden rounded-md border bg-muted">
                      {thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={thumbnail}
                          alt={product?.name}
                          className="size-full object-cover"
                        />
                      ) : (
                        <div className="flex size-full items-center justify-center text-muted-foreground text-xs">
                          No image
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col gap-1 min-w-0">
                    {product ? (
                      <Link
                        href={`/product/${product.slug}`}
                        className="line-clamp-1 text-sm font-medium hover:underline"
                      >
                        {product.name}
                      </Link>
                    ) : (
                      <span className="text-sm font-medium">Unavailable item</span>
                    )}
                    {variant?.sku && (
                      <p className="text-xs text-muted-foreground">SKU: {variant.sku}</p>
                    )}
                    {item.availability === "insufficient_stock" && (
                      <p className="text-xs text-destructive">Available stock: {variant.stock}</p>
                    )}

                    <div className="mt-auto flex items-center justify-between gap-4 pt-2">
                      <div className="flex items-center gap-1 rounded-md border">
                        <button
                          className="flex size-7 items-center justify-center rounded-l-md hover:bg-muted disabled:opacity-40"
                          disabled={pending || !variant || item.quantity <= 1}
                          onClick={() => updateItem(item.variantId, item.quantity - 1)}
                        >
                          <Minus className="size-3" />
                        </button>
                        <span className="min-w-8 text-center text-sm font-medium">
                          {item.quantity}
                        </span>
                        <button
                          className="flex size-7 items-center justify-center rounded-r-md hover:bg-muted disabled:opacity-40"
                          disabled={pending || !variant || item.quantity >= variant.stock}
                          onClick={() => updateItem(item.variantId, item.quantity + 1)}
                        >
                          <Plus className="size-3" />
                        </button>
                      </div>

                      <div className="flex items-baseline gap-1.5">
                        {item.lineTotal !== undefined && (
                          <span className="text-sm font-semibold">
                            {formatPrice(item.lineTotal)}
                          </span>
                        )}
                        {hasSale && (
                          <span className="text-xs text-muted-foreground line-through">
                            {formatPrice(item.listLineTotal)}
                          </span>
                        )}
                      </div>

                      <button
                        className="text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40"
                        disabled={pending}
                        onClick={() => removeItem(item.variantId)}
                        title="Remove item"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="h-fit rounded-lg border bg-card p-5 grid gap-4">
            <h2 className="font-semibold">Order summary</h2>
            <Separator />

            <div className="grid gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  Subtotal ({count} {count === 1 ? "item" : "items"})
                </span>
                <span className="font-medium">{pricing ? formatPrice(pricing.subtotal) : "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Shipping</span>
                <span className="font-medium">{pricing ? formatPrice(pricing.shipping) : "—"}</span>
              </div>
            </div>

            <Separator />

            <div className="flex justify-between text-base font-semibold">
              <span>Total</span>
              <span>{pricing ? formatPrice(pricing.total) : "—"}</span>
            </div>

            <Button
              className="w-full bg-[#033936] text-white hover:bg-[#022826]"
              size="lg"
              disabled={!pricing?.canCheckout || status === "loading"}
              onClick={() => router.push(isAuthenticated ? "/checkout" : "/sign-in?from=/checkout")}
            >
              Proceed to checkout
            </Button>

            <Button variant="outline" className="w-full" asChild>
              <Link href="/">Continue shopping</Link>
            </Button>
            <div className="grid gap-3 border-t pt-4 text-xs text-muted-foreground">
              <p className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-[#033936]" />
                Secure payments powered by Razorpay
              </p>
              <p className="flex items-center gap-2">
                <Clock3 className="size-4 text-[#033936]" />
                Fast wholesale order processing
              </p>
              <p className="flex items-center gap-2">
                <BadgeIndianRupee className="size-4 text-[#033936]" />
                Transparent pricing, no hidden fees
              </p>
              <p className="flex items-center gap-2">
                <Star className="size-4 text-[#033936]" />
                Trusted quality for every order
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
