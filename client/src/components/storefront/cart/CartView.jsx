"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import Link from "next/link";
import { Loader2, Trash2, ShoppingBag, Plus, Minus } from "lucide-react";

import { addressLabel } from "@/lib/customerAddress.mjs";
import { deliveryAddress, deliveryKey, isDomesticAddress } from "@/lib/cartDelivery.mjs";
import { selectDeliveryAddress, refreshDelivery } from "@/redux/slices/cartSlice";
import { useCart } from "@/hooks/storefront/useCart";
import { detailSeparator, formatDiscount, formatPrice } from "@/lib/formatCurrency";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

  const address = useSelector(deliveryAddress),
    key = useSelector(deliveryKey);
  const customerId = useSelector((s) => s.customerAuth.user?.id);
  const saved = useSelector((s) => s.customerAuth.user?.addresses);
  const result = useSelector((s) => s.cart.delivery);
  const delivery = key && result?.key === key ? result : null;
  const discount =
    items.reduce(
      (sum, i) => sum + Math.max(0, Math.round((i.listLineTotal - i.lineTotal) * 100) || 0),
      0
    ) / 100;
  const method = useSelector((s) => s.cart.paymentMethod);
  const restrictions = useSelector((s) => s.cart.eligibilityReasons);
  const eligibleAddresses = saved?.filter(isDomesticAddress);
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
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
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
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="surface divide-y divide-border overflow-hidden rounded-xl">
            {items.map((item) => {
              const variant = item.variant;
              const product = variant?.product;
              const hasSale = item.listLineTotal > item.lineTotal;
              const thumbnail = variant?.images?.[0]?.url || product?.images?.[0]?.url;
              const pending = isPending(item.variantId);
              const minimum = variant?.minPurchaseQuantity ?? 1;
              const maximum = Math.min(
                variant?.stock ?? 0,
                variant?.maxPurchaseQuantity ?? Infinity
              );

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
                        className="line-clamp-2 text-sm font-medium hover:underline"
                      >
                        {product.name}
                      </Link>
                    ) : (
                      <span className="text-sm font-medium">Unavailable item</span>
                    )}
                    {!!variant?.options?.length && (
                      <p className="text-xs text-muted-foreground">
                        {variant.options
                          .map(({ name, value }) => `${name}: ${value}`)
                          .join(detailSeparator)}
                      </p>
                    )}
                    {variant?.sku && (
                      <p className="text-xs text-muted-foreground">SKU: {variant.sku}</p>
                    )}
                    {item.quantityLimits && (
                      <p className="text-xs text-destructive">
                        {maximum < minimum
                          ? "Not enough stock for the minimum quantity. Remove this item to continue."
                          : `Choose a quantity between ${minimum} and ${maximum}.`}
                      </p>
                    )}
                    {item.availability === "insufficient_stock" && (
                      <p className="text-xs text-destructive">Available stock: {variant.stock}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2">
                      <div className="flex items-center gap-1 rounded-md border">
                        <button
                          className="flex size-9 items-center justify-center rounded-l-md hover:bg-muted disabled:opacity-40"
                          aria-label="Decrease quantity"
                          disabled={pending || !variant || item.quantity <= minimum}
                          onClick={() => updateItem(item.variantId, item.quantity - 1)}
                        >
                          <Minus className="size-3" />
                        </button>
                        <span className="min-w-8 text-center text-sm font-medium">
                          {item.quantity}
                        </span>
                        <button
                          className="flex size-9 items-center justify-center rounded-r-md hover:bg-muted disabled:opacity-40"
                          aria-label="Increase quantity"
                          disabled={pending || !variant || item.quantity >= maximum}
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
                        className="ml-auto flex size-9 items-center justify-center text-muted-foreground hover:text-destructive disabled:opacity-40"
                        disabled={pending}
                        onClick={() => removeItem(item.variantId)}
                        aria-label="Remove item"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <Card className="grid gap-4 p-5">
            <h2 className="font-semibold">Order summary</h2>
            <Separator />

            {Object.values(restrictions)
              .filter(({ code }) => code === "PRODUCT_PAYMENT_RESTRICTED")
              .map(({ message }) => (
                <p key={message} role="status" className="text-sm text-muted-foreground">
                  {message}
                </p>
              ))}

            <div className="grid gap-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  Subtotal ({count} {count === 1 ? "item" : "items"})
                </span>
                <span className="font-medium">
                  {pricing ? formatPrice(pricing.subtotal + discount) : "—"}
                </span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between">
                  <span>Discount</span>
                  <span>{formatDiscount(discount)}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">
                  {method === "cod" && delivery?.chargePaise != null && delivery.codFeePaise == null
                    ? "Shipping incl. COD"
                    : "Shipping"}
                </span>
                <span className="font-medium">
                  {delivery?.chargePaise === 0
                    ? "Free shipping"
                    : delivery?.chargePaise != null
                      ? formatPrice((delivery.chargePaise - (delivery.codFeePaise ?? 0)) / 100)
                      : !isAuthenticated
                        ? "Sign in to calculate shipping"
                        : !address
                          ? "Add address to calculate shipping"
                          : delivery?.error || "Calculating…"}
                </span>
              </div>
            </div>

            {delivery?.codFeePaise > 0 && (
              <div className="flex justify-between gap-2 text-sm">
                <span>Cash on Delivery fee</span>
                <span>{formatPrice(delivery.codFeePaise / 100)}</span>
              </div>
            )}
            {isAuthenticated && (
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span>Delivery address</span>
                  <Link href="/checkout" className="text-primary underline underline-offset-4">
                    {address ? "Edit" : "Add address"}
                  </Link>
                </div>
                {address && (
                  <Select
                    value={address._id}
                    onValueChange={(value) => {
                      if (!value) return;
                      dispatch(selectDeliveryAddress(value));
                      sessionStorage.setItem("delivery-address:" + customerId, value);
                    }}
                  >
                    <SelectTrigger aria-label="Change delivery address" className="w-full">
                      <SelectValue>
                        {addressLabel(address)}
                        {detailSeparator}
                        {address.postalCode}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {eligibleAddresses.map((a) => (
                        <SelectItem key={a._id} value={a._id}>
                          {addressLabel(a)}
                          {detailSeparator}
                          {a.postalCode}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
            {delivery?.error && (
              <Button variant="outline" onClick={() => dispatch(refreshDelivery())}>
                Retry shipping
              </Button>
            )}
            <Separator />

            <div className="flex justify-between text-base font-semibold">
              <span>
                {delivery?.chargePaise != null ? "Estimated total" : "Total before delivery"}
              </span>
              <span>
                {pricing
                  ? formatPrice(
                      (Math.round(pricing.subtotal * 100) + (delivery?.chargePaise || 0)) / 100
                    )
                  : "—"}
              </span>
            </div>

            <Button
              className="h-11 w-full"
              size="lg"
              disabled={!pricing?.canCheckout || status === "loading"}
              onClick={() => router.push(isAuthenticated ? "/checkout" : "/sign-in?from=/checkout")}
            >
              Proceed to checkout
            </Button>

            <Link
              href="/"
              className="text-center text-sm text-primary underline-offset-4 hover:underline"
            >
              Continue shopping
            </Link>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
