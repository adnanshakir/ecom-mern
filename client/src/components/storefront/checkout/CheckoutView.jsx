"use client";

import { PricingBreakdown } from "@/components/orders/OrderSections";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import { ArrowLeft, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { selectPaymentMethod } from "@/redux/slices/cartSlice";
import { refreshCustomerCart } from "@/redux/slices/cartSlice";
import {
  createPaymentOrderRequest,
  retryPaymentRequest,
  quoteCheckoutRequest,
  reconcilePaymentRequest,
  verifyPaymentRequest,
} from "@/services/storefront/payments";
import { SavedAddresses } from "../account/SavedAddresses";
import { selectedSavedAddress, addressFingerprint } from "@/lib/cartDelivery.mjs";
import { detailSeparator, formatPrice } from "@/lib/formatCurrency";
import { Button } from "@/components/ui/button";

import { loadRazorpay } from "@/services/storefront/razorpay";
const RECONCILIATION_STORAGE_KEY = "fibio:pending-reconciliation";
const RECONCILIATION_POLL_MS = 4000;
export function CheckoutView() {
  const owner = useSelector((state) => state.customerAuth.user?.id);
  return <Checkout key={owner || "anonymous"} />;
}

function Checkout() {
  const router = useRouter();
  const dispatch = useDispatch();
  const authStatus = useSelector((state) => state.customerAuth.status);
  const authReady = useSelector((state) => state.customerAuth.authReady);
  const user = useSelector((state) => state.customerAuth.user);
  const customerId = user?.id;
  const reconciliationKey = `${RECONCILIATION_STORAGE_KEY}:${customerId}`;
  const cartQuoteId = useSelector((state) => state.cart.pricing?.quoteId);
  const [directCheckoutItem, setDirectCheckoutItem] = useState(undefined);
  const [quoteResult, setQuoteResult] = useState(null);
  const paymentMethod = useSelector((s) => s.cart.paymentMethod);
  const setPaymentMethod = (value) => dispatch(selectPaymentMethod(value));
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [isPaying, setIsPaying] = useState(false);
  const selectedAddress = useSelector(selectedSavedAddress);
  const selectedAddressId = selectedAddress?._id;
  const [recovery, setPaymentReconciliation] = useState(null);
  const paymentReconciliation = recovery?.customerId === customerId ? recovery : null;
  const [isReconciling, setIsReconciling] = useState(false);
  const idempotencyKeyRef = useRef("");
  const reconcilingRef = useRef(false);
  const paymentInProgress = useRef(false);

  const persistPendingReconciliation = (recoveryState) => {
    if (!recoveryState) {
      sessionStorage.removeItem(reconciliationKey);
      setPaymentReconciliation(null);
      return;
    }
    const payload = {
      customerId,
      razorpayOrderId: recoveryState.razorpayOrderId,
      razorpayPaymentId: recoveryState.razorpayPaymentId,
      status: recoveryState.status || "pending",
      idempotencyKey: recoveryState.idempotencyKey || idempotencyKeyRef.current || "",
    };
    sessionStorage.setItem(reconciliationKey, JSON.stringify(payload));
    setPaymentReconciliation(payload);
  };

  useEffect(() => {
    if (!customerId) return;
    idempotencyKeyRef.current = "";
    const storedReconciliation = sessionStorage.getItem(reconciliationKey);
    if (storedReconciliation) {
      try {
        const parsed = JSON.parse(storedReconciliation);
        if (parsed?.razorpayOrderId && parsed?.razorpayPaymentId) {
          if (parsed.idempotencyKey) {
            idempotencyKeyRef.current = parsed.idempotencyKey;
          }
          queueMicrotask(() => setPaymentReconciliation({ ...parsed, customerId }));
        } else {
          sessionStorage.removeItem(reconciliationKey);
        }
      } catch {
        sessionStorage.removeItem(reconciliationKey);
      }
    }
  }, [customerId, reconciliationKey]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("buyNow") !== "1") {
      queueMicrotask(() => setDirectCheckoutItem(null));
      return;
    }
    try {
      const parsedItem = JSON.parse(sessionStorage.getItem("fibio:buy-now"));
      const variantId = parsedItem?.variantId ?? parsedItem?.variant?._id;
      if (
        /^[a-f\d]{24}$/i.test(variantId ?? "") &&
        Number.isSafeInteger(parsedItem.quantity) &&
        parsedItem.quantity > 0
      ) {
        queueMicrotask(() => setDirectCheckoutItem({ variantId, quantity: parsedItem.quantity }));
        return;
      }
    } catch {
      sessionStorage.removeItem("fibio:buy-now");
    }
    queueMicrotask(() => setDirectCheckoutItem(false));
  }, []);

  useEffect(() => {
    if (authReady && authStatus !== "authenticated") {
      const params = new URLSearchParams(window.location.search);
      const returnPath = params.get("buyNow") === "1" ? "/checkout?buyNow=1" : "/checkout";
      router.replace(`/sign-in?from=${encodeURIComponent(returnPath)}`);
    }
  }, [authReady, authStatus, router]);

  const selectionKey = directCheckoutItem
    ? `${directCheckoutItem.variantId}:${directCheckoutItem.quantity}`
    : cartQuoteId || "cart";
  const addressVersion = addressFingerprint(selectedAddress);
  const quoteKey = `${customerId}:${selectionKey}:${selectedAddressId}:${addressVersion}:${paymentMethod}:${quoteAttempt}`;
  const quote = quoteResult?.key === quoteKey ? quoteResult.data : null;
  const quoteError =
    quoteResult?.key === quoteKey ? (quoteResult.error ?? quote?.deliveryError) : null;
  const eligibility = quote?.eligibility;
  const canPlaceOrder = Boolean(
    quote?.delivery?.options?.length &&
    quote.pricing.canCheckout &&
    eligibility?.[paymentMethod] !== false
  );
  // Older servers can return a priced delivery without explicit method eligibility.
  const canTryMethod = (method) =>
    eligibility?.[method] ??
    Boolean(selectedAddressId && (quote?.delivery || quoteError?.status === 422));

  useEffect(() => {
    if (
      authStatus !== "authenticated" ||
      directCheckoutItem === undefined ||
      directCheckoutItem === false
    )
      return;
    const controller = new AbortController();
    quoteCheckoutRequest(
      { ...directCheckoutItem, addressId: selectedAddressId || undefined, paymentMethod },
      controller.signal
    )
      .then(({ data }) => {
        if (!controller.signal.aborted) setQuoteResult({ key: quoteKey, data: data.data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setQuoteResult({
            key: quoteKey,
            error: {
              message: error.response?.data?.message || "Unable to load current checkout prices.",
              status: error.response?.status,
              retryable:
                !error.response || error.response.status >= 500 || error.response.status === 429,
            },
          });
      });
    const timer = setTimeout(() => setQuoteAttempt((n) => n + 1), 300000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [authStatus, directCheckoutItem, quoteKey, selectedAddressId, customerId, paymentMethod]);

  const checkoutItems = quote?.items ?? [];
  const checkoutCount = checkoutItems.reduce((sum, item) => sum + item.quantity, 0);

  const checkoutKey =
    "checkout-attempt:" +
    JSON.stringify([
      customerId,
      selectionKey,
      selectedAddressId,
      paymentMethod,
      quote?.pricing.quoteId,
    ]);
  const clearCheckoutAttempt = () => {
    idempotencyKeyRef.current = "";
    sessionStorage.removeItem(checkoutKey);
    sessionStorage.removeItem(checkoutKey + ":order");
  };

  const applyPaymentOutcome = ({
    outcomeStatus,
    orderId,
    message,
    razorpayOrderId,
    razorpayPaymentId,
    fallbackErrorMessage,
    notifyPending = true,
  }) => {
    if (outcomeStatus === "paid") {
      clearCheckoutAttempt();
      persistPendingReconciliation(null);
      if (!directCheckoutItem) dispatch(refreshCustomerCart());
      sessionStorage.removeItem("fibio:buy-now");
      toast.success("Payment successful");
      router.replace(`/account/orders/${orderId}`);
      return true;
    }
    if (outcomeStatus === "refunded") {
      clearCheckoutAttempt();
      persistPendingReconciliation(null);
      toast.error(
        message || "An item went out of stock after checkout began. Your payment has been refunded."
      );
      return true;
    }
    if (outcomeStatus === "failed") {
      idempotencyKeyRef.current = "";
      persistPendingReconciliation(null);
      toast.error(fallbackErrorMessage || "Payment was unsuccessful. You can try again.");
      return true;
    }
    if (outcomeStatus === "refund_pending") {
      persistPendingReconciliation({
        razorpayOrderId,
        razorpayPaymentId,
        status: "refund_pending",
        idempotencyKey: idempotencyKeyRef.current,
      });
      if (notifyPending) {
        toast.error(
          message ||
            "Item went out of stock after checkout; confirming your refund before allowing a new order."
        );
      }
      return false;
    }

    persistPendingReconciliation({
      razorpayOrderId,
      razorpayPaymentId,
      status: "pending",
      idempotencyKey: idempotencyKeyRef.current,
    });
    if (notifyPending) {
      toast.error("Payment is still being confirmed. Please do not retry yet.");
    }
    return false;
  };

  const runSingleReconciliation = async (targetReconciliation, { notifyPending = false } = {}) => {
    if (!targetReconciliation?.razorpayOrderId || !targetReconciliation?.razorpayPaymentId) return;
    if (reconcilingRef.current) return;
    reconcilingRef.current = true;
    setIsReconciling(true);
    try {
      const { data: reconciliation } = await reconcilePaymentRequest({
        razorpayOrderId: targetReconciliation.razorpayOrderId,
        razorpayPaymentId: targetReconciliation.razorpayPaymentId,
      });
      applyPaymentOutcome({
        outcomeStatus: reconciliation.data?.status,
        orderId: reconciliation.data?.orderId,
        message: reconciliation.message,
        razorpayOrderId: targetReconciliation.razorpayOrderId,
        razorpayPaymentId: targetReconciliation.razorpayPaymentId,
        notifyPending,
      });
    } catch {
      if (notifyPending) {
        toast.error("Still waiting for payment gateway confirmation.");
      }
    } finally {
      reconcilingRef.current = false;
      setIsReconciling(false);
    }
  };

  useEffect(() => {
    if (!authReady || authStatus !== "authenticated" || !paymentReconciliation) return;
    let cancelled = false;
    const immediateTimer = setTimeout(() => {
      if (!cancelled) {
        runSingleReconciliation(paymentReconciliation, { notifyPending: false });
      }
    }, 300);
    const interval = setInterval(() => {
      if (!cancelled) {
        runSingleReconciliation(paymentReconciliation, { notifyPending: false });
      }
    }, RECONCILIATION_POLL_MS);

    return () => {
      cancelled = true;
      clearTimeout(immediateTimer);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authReady,
    authStatus,
    paymentReconciliation?.razorpayOrderId,
    paymentReconciliation?.razorpayPaymentId,
    paymentReconciliation?.status,
  ]);

  const pay = async () => {
    if (paymentInProgress.current || !canPlaceOrder) return;
    if (!selectedAddressId || paymentReconciliation) {
      if (paymentReconciliation) {
        toast.error(
          paymentReconciliation.status === "refund_pending"
            ? "Please wait while your refund is confirmed before starting a new checkout"
            : "Please wait while we confirm the previous payment"
        );
      }
      if (!selectedAddressId) toast.error("Select or add a delivery address first");
      return;
    }

    const finishPayment = () => {
      paymentInProgress.current = false;
      setIsPaying(false);
    };
    paymentInProgress.current = true;
    setIsPaying(true);
    try {
      const Razorpay = paymentMethod === "prepaid" ? await loadRazorpay() : null;
      if (paymentMethod === "prepaid" && typeof Razorpay !== "function")
        throw new Error("Payment gateway is unavailable");
      idempotencyKeyRef.current = sessionStorage.getItem(checkoutKey) || "";
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `chk_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
      }
      sessionStorage.setItem(checkoutKey, idempotencyKeyRef.current);
      const previousOrderId =
        paymentMethod === "prepaid" && sessionStorage.getItem(checkoutKey + ":order");
      const { data: orderResponse } = previousOrderId
        ? await retryPaymentRequest(previousOrderId)
        : await createPaymentOrderRequest(
            selectedAddressId,
            { ...directCheckoutItem, paymentMethod },
            idempotencyKeyRef.current,
            quote.pricing.quoteId
          );
      const order = orderResponse.data;
      if (previousOrderId && order.status) {
        if (order.status === "paid" || order.status === "refunded") clearCheckoutAttempt();
        if (!directCheckoutItem) dispatch(refreshCustomerCart());
        router.replace("/account/orders/" + previousOrderId);
        return;
      }
      if (paymentMethod === "prepaid")
        sessionStorage.setItem(checkoutKey + ":order", order.orderId);
      if (paymentMethod === "cod") {
        sessionStorage.removeItem(checkoutKey);
        sessionStorage.removeItem("fibio:buy-now");
        if (!directCheckoutItem) dispatch(refreshCustomerCart());
        router.replace("/account/orders/" + order.orderId);
        return;
      }
      const razorpay = new Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "Fibio Wholesale",
        description: `${checkoutCount} item${checkoutCount === 1 ? "" : "s"}`,
        order_id: order.razorpayOrderId,
        prefill: {
          name: quote.shippingAddress?.fullName || selectedAddress?.fullName || user?.name || "",
        },
        theme: { color: "#033936" },
        handler: async (payment) => {
          reconcilingRef.current = true;
          try {
            persistPendingReconciliation({
              razorpayOrderId: payment.razorpay_order_id,
              razorpayPaymentId: payment.razorpay_payment_id,
            });
            const { data: verifyResponse } = await verifyPaymentRequest(payment);
            const verifiedStatus = verifyResponse.data?.status;
            applyPaymentOutcome({
              outcomeStatus: verifiedStatus,
              orderId: verifyResponse.data?.orderId || order.orderId,
              message: verifyResponse.message,
              razorpayOrderId: payment.razorpay_order_id,
              razorpayPaymentId: payment.razorpay_payment_id,
            });
          } catch (error) {
            persistPendingReconciliation({
              razorpayOrderId: payment.razorpay_order_id,
              razorpayPaymentId: payment.razorpay_payment_id,
              status: "pending",
              idempotencyKey: idempotencyKeyRef.current,
            });
            try {
              const { data: reconciliation } = await reconcilePaymentRequest({
                razorpayOrderId: payment.razorpay_order_id,
                razorpayPaymentId: payment.razorpay_payment_id,
              });
              applyPaymentOutcome({
                outcomeStatus: reconciliation.data?.status,
                orderId: reconciliation.data?.orderId,
                message: reconciliation.message,
                razorpayOrderId: payment.razorpay_order_id,
                razorpayPaymentId: payment.razorpay_payment_id,
              });
            } catch (reconciliationError) {
              toast.error(
                reconciliationError.response?.data?.message ||
                  error.response?.data?.message ||
                  "Payment outcome is still being confirmed"
              );
            }
          } finally {
            reconcilingRef.current = false;
            finishPayment();
          }
        },
        modal: { ondismiss: finishPayment },
      });
      razorpay.on("payment.failed", (response) => {
        finishPayment();
        const paymentId = response.error?.metadata?.payment_id;
        const paymentOrderId = response.error?.metadata?.order_id || order.razorpayOrderId;
        if (!paymentId) {
          idempotencyKeyRef.current = "";
          persistPendingReconciliation(null);
          toast.error(response.error?.description || "Payment failed");
          return;
        }

        persistPendingReconciliation({
          razorpayOrderId: paymentOrderId,
          razorpayPaymentId: paymentId,
          status: "pending",
          idempotencyKey: idempotencyKeyRef.current,
        });
        reconcilingRef.current = true;
        reconcilePaymentRequest({
          razorpayOrderId: paymentOrderId,
          razorpayPaymentId: paymentId,
        })
          .then(({ data: reconciliation }) => {
            applyPaymentOutcome({
              outcomeStatus: reconciliation.data?.status,
              orderId: reconciliation.data?.orderId,
              message: reconciliation.message,
              razorpayOrderId: paymentOrderId,
              razorpayPaymentId: paymentId,
              fallbackErrorMessage: response.error?.description || "Payment failed",
            });
          })
          .catch(() => {
            toast.error("Payment outcome is still being confirmed. Please do not retry yet.");
          })
          .finally(() => {
            reconcilingRef.current = false;
          });
      });
      razorpay.open();
    } catch (error) {
      const code = error.response?.data?.code;
      if (code === "PAYMENT_ATTEMPT_CLOSED") {
        clearCheckoutAttempt();
        setQuoteAttempt((attempt) => attempt + 1);
        if (!directCheckoutItem) dispatch(refreshCustomerCart());
      }
      if (code === "QUOTE_CHANGED") {
        idempotencyKeyRef.current = "";
        setQuoteAttempt((attempt) => attempt + 1);
        dispatch(refreshCustomerCart());
      }
      toast.error(error.response?.data?.message || error.message || "Unable to start payment");
      finishPayment();
    }
  };

  if (!authReady || authStatus === "loading" || directCheckoutItem === undefined) {
    return (
      <div className="flex justify-center py-32">
        <Loader2 className="size-5 animate-spin" />
      </div>
    );
  }
  if (authStatus !== "authenticated" || !user) return null;
  if (directCheckoutItem === false)
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <p role="alert">Select a product to use Buy now.</p>
        <Button className="mt-4" onClick={() => router.push("/cart")}>
          Back to cart
        </Button>
      </div>
    );
  if (quote && !checkoutItems.length && !paymentReconciliation) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <p className="font-medium">Your cart is empty.</p>
        <Button className="mt-4" onClick={() => router.push("/")}>
          Continue shopping
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => {
            if (typeof window !== "undefined" && window.history.length > 1) {
              router.back();
            } else {
              router.push("/cart");
            }
          }}
        >
          <ArrowLeft className="size-4" />
          Back
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="rounded-lg border bg-card p-6">
          <SavedAddresses
            user={user}
            selectedId={selectedAddressId}
            quotedAddress={quote?.shippingAddress}
            checkout
            disabled={isPaying}
          />
        </div>

        <div className="h-fit rounded-lg border bg-card p-6">
          <h2 className="text-xl font-semibold">Order summary</h2>
          <fieldset className="mt-5 space-y-2">
            <legend className="font-semibold">Payment method</legend>
            {["prepaid", "cod"].map((value) => {
              const disabled = !canTryMethod(value) || isPaying;
              return (
                <label
                  key={value}
                  className={"flex items-center gap-2 text-sm " + (disabled ? "opacity-55" : "")}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    checked={paymentMethod === value}
                    disabled={disabled}
                    onChange={() => setPaymentMethod(value)}
                  />
                  {value === "cod" ? "Cash on Delivery" : "Pay online with Razorpay"}
                </label>
              );
            })}
            {selectedAddressId && !quote && !quoteError && (
              <p role="status" className="text-sm text-muted-foreground">
                Checking delivery…
              </p>
            )}
            {Object.entries(quote?.eligibilityReasons ?? {})
              .filter(([, reason]) => reason.code !== "DELIVERY_UNAVAILABLE")
              .map(([method, reason]) => (
                <p key={method} role="status" className="text-sm text-muted-foreground">
                  {reason.message}
                </p>
              ))}
            {selectedAddressId &&
              eligibility &&
              !eligibility.prepaid &&
              !eligibility.cod &&
              (!Object.keys(quote?.eligibilityReasons ?? {}).length ||
                Object.values(quote.eligibilityReasons).some(
                  (reason) => reason.code === "DELIVERY_UNAVAILABLE"
                )) && (
                <p role="status" className="text-sm">
                  Delivery is unavailable for this pincode. Please select another address.
                </p>
              )}
            {eligibility?.prepaid &&
              !eligibility.cod &&
              !quote?.eligibilityReasons?.cod?.products && (
                <p className="text-sm text-muted-foreground">
                  Cash on Delivery is unavailable for this pincode.
                </p>
              )}
            {eligibility &&
              !eligibility.prepaid &&
              eligibility.cod &&
              (!quote?.eligibilityReasons?.prepaid ||
                quote.eligibilityReasons.prepaid.code === "DELIVERY_UNAVAILABLE") && (
                <p className="text-sm text-muted-foreground">
                  Online payment is unavailable for this pincode.
                </p>
              )}
            {quote?.delivery && (
              <p className="text-sm">
                Delivery available
                {quote.delivery.options[0]?.estimatedDelivery &&
                  detailSeparator + quote.delivery.options[0].estimatedDelivery}
              </p>
            )}
            {quoteError && (
              <div className="grid gap-2 text-sm" role="alert">
                <p>
                  {quoteError.retryable
                    ? "Unable to check delivery right now."
                    : quoteError.message}
                </p>
                {quoteError.retryable && (
                  <Button
                    className="w-fit"
                    variant="outline"
                    onClick={() => setQuoteAttempt((n) => n + 1)}
                  >
                    Retry delivery
                  </Button>
                )}
              </div>
            )}
          </fieldset>
          {quote && (!selectedAddressId || quote.delivery) && (
            <div className="mt-6 border-t pt-4">
              <PricingBreakdown
                pricing={quote.pricing}
                method={paymentMethod}
                shippingAvailable={Boolean(quote.delivery)}
                checkout
              />
            </div>
          )}
          {paymentReconciliation && (
            <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <p className="font-medium text-foreground">
                {paymentReconciliation.status === "refund_pending"
                  ? "Refund confirmation in progress"
                  : "Confirming payment status…"}
              </p>
              <p className="mt-1 text-muted-foreground">
                {paymentReconciliation.status === "refund_pending"
                  ? "An item went out of stock after checkout. Please wait for refund confirmation before placing a new order."
                  : "We are checking with the payment gateway. Do not retry payment yet."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 w-full"
                disabled={isReconciling}
                onClick={() =>
                  runSingleReconciliation(paymentReconciliation, { notifyPending: true })
                }
              >
                {isReconciling ? (
                  <>
                    <Loader2 className="mr-1.5 size-3 animate-spin" />
                    Checking…
                  </>
                ) : (
                  "Check status now"
                )}
              </Button>
            </div>
          )}
          <Button
            className="mt-6 w-full bg-[#033936] text-white hover:bg-[#022826]"
            size="lg"
            onClick={pay}
            disabled={isPaying || !canPlaceOrder || Boolean(paymentReconciliation)}
          >
            {isPaying ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                {paymentMethod === "cod" ? "Placing order…" : "Opening payment…"}
              </>
            ) : paymentReconciliation ? (
              "Reconciling previous checkout…"
            ) : paymentMethod === "cod" ? (
              "Place order"
            ) : (
              "Pay securely"
            )}
          </Button>
          <p className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="size-4" />
            {paymentMethod === "cod"
              ? "Pay when your order arrives"
              : "Payments secured by Razorpay"}
          </p>
        </div>
      </div>
    </div>
  );
}
