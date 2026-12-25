"use client";

import { PricingBreakdown } from "@/components/orders/OrderSections";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDispatch, useSelector, useStore } from "react-redux";
import { ArrowLeft, Loader2, MapPin, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { setCustomerAuthSession } from "@/redux/slices/customerAuthSlice";
import { selectDeliveryAddress, selectPaymentMethod } from "@/redux/slices/cartSlice";
import { refreshCustomerCart } from "@/redux/slices/cartSlice";
import {
  createPaymentOrderRequest,
  retryPaymentRequest,
  quoteCheckoutRequest,
  reconcilePaymentRequest,
  verifyPaymentRequest,
} from "@/services/storefront/payments";
import {
  getCustomerProfileRequest,
  updateCustomerProfileRequest,
} from "@/services/storefront/customerAuth";
import { formatPrice } from "@/lib/formatCurrency";
import { Button } from "@/components/ui/button";

import { loadRazorpay } from "@/services/storefront/razorpay";
const RECONCILIATION_STORAGE_KEY = "fibio:pending-reconciliation";
const RECONCILIATION_POLL_MS = 4000;
const EMPTY_ADDRESS = {
  label: "Home",
  fullName: "",
  line1: "",
  line2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "India",
  phone: "",
};

const ADDRESS_FIELD_CONFIG = [
  { key: "label", placeholder: "Label (e.g. Home, Office)" },
  { key: "fullName", placeholder: "Full name *" },
  { key: "line1", placeholder: "House / flat / street *" },
  { key: "line2", placeholder: "Landmark / area (optional)" },
  { key: "city", placeholder: "City *" },
  { key: "state", placeholder: "State" },
  { key: "postalCode", placeholder: "Postal code *" },
  { key: "phone", placeholder: "Recipient mobile number *" },
];

const getDefaultFullName = (currentUser) => {
  const candidate = currentUser?.name?.trim();
  if (!candidate) return "";
  if (candidate === currentUser?.phoneNumber || candidate === currentUser?.phone) return "";
  if (/^(?:\+?91)?\d{10}$/.test(candidate.replace(/\s/g, ""))) return "";
  return candidate;
};

export function CheckoutView() {
  const router = useRouter();
  const dispatch = useDispatch();
  const authStatus = useSelector((state) => state.customerAuth.status);
  const authReady = useSelector((state) => state.customerAuth.authReady);
  const user = useSelector((state) => state.customerAuth.user);
  const customerId = user?.id;
  const authEpoch = useSelector((state) => state.customerAuth.authEpoch);
  const store = useStore();
  const currentAddressSession = () => {
    const auth = store.getState().customerAuth;
    if (
      auth.status !== "authenticated" ||
      auth.user?.id !== customerId ||
      auth.authEpoch !== authEpoch
    ) {
      return null;
    }
    return auth.user;
  };
  const reconciliationKey = `${RECONCILIATION_STORAGE_KEY}:${customerId}`;
  const cartQuoteId = useSelector((state) => state.cart.pricing?.quoteId);
  const [directCheckoutItem, setDirectCheckoutItem] = useState(undefined);
  const [quoteResult, setQuoteResult] = useState(null);
  const paymentMethod = useSelector((s) => s.cart.paymentMethod);
  const setPaymentMethod = (value) => dispatch(selectPaymentMethod(value));
  const [alternate, setAlternate] = useState(null);
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [isPaying, setIsPaying] = useState(false);
  const [addresses, setAddresses] = useState([]);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [addressForm, setAddressForm] = useState(null);
  const [addressOwner, setAddressOwner] = useState(null);
  const addressLoading = addressOwner !== customerId;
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

  useEffect(() => {
    if (!authReady || authStatus !== "authenticated") return;
    const controller = new AbortController();
    getCustomerProfileRequest(controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const savedAddresses = data.data?.addresses || [];
        setAddresses(savedAddresses);
        setSelectedAddressId(
          savedAddresses.find(
            (a) => a._id === sessionStorage.getItem("delivery-address:" + customerId)
          )?._id ||
            savedAddresses.find((address) => address.isDefault)?._id ||
            savedAddresses[0]?._id ||
            ""
        );
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setAddresses([]);
        setSelectedAddressId("");
        toast.error("Unable to load saved addresses");
      })
      .finally(() => {
        if (!controller.signal.aborted) setAddressOwner(customerId);
      });
    return () => controller.abort();
  }, [authReady, authStatus, customerId]);

  const selectionKey = directCheckoutItem
    ? `${directCheckoutItem.variantId}:${directCheckoutItem.quantity}`
    : cartQuoteId || "cart";
  const addressVersion = JSON.stringify(addresses.find((a) => a._id === selectedAddressId));
  const quoteKey = `${customerId}:${selectionKey}:${selectedAddressId}:${addressVersion}:${paymentMethod}:${quoteAttempt}`;
  const quote = quoteResult?.key === quoteKey ? quoteResult.data : null;
  const quoteError = quoteResult?.key === quoteKey ? quoteResult.error : null;
  useEffect(() => {
    if (
      authStatus !== "authenticated" ||
      directCheckoutItem === undefined ||
      directCheckoutItem === false
    )
      return;
    const controller = new AbortController();
    const other = paymentMethod === "cod" ? "prepaid" : "cod";
    if (selectedAddressId) {
      dispatch(selectDeliveryAddress(selectedAddressId));
      sessionStorage.setItem("delivery-address:" + customerId, selectedAddressId);
      quoteCheckoutRequest(
        { ...directCheckoutItem, addressId: selectedAddressId, paymentMethod: other },
        controller.signal
      )
        .then(({ data }) => {
          if (!controller.signal.aborted)
            setAlternate({
              key: quoteKey,
              available: Boolean(data.data.delivery?.options?.length),
            });
        })
        .catch(() => {
          if (!controller.signal.aborted) setAlternate({ key: quoteKey, available: false });
        });
    }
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
            error: error.response?.data?.message || "Unable to load current checkout prices.",
          });
      });
    const timer = setTimeout(() => setQuoteAttempt((n) => n + 1), 300000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    authStatus,
    directCheckoutItem,
    quoteKey,
    selectedAddressId,
    customerId,
    paymentMethod,
    dispatch,
  ]);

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

  /** Replace the saved addresses with the current list from this tab. */
  const saveAddress = async (event) => {
    event.preventDefault();
    const nextAddress = { ...addressForm };
    if (!nextAddress.fullName?.trim() || !nextAddress.line1.trim() || !nextAddress.city.trim()) {
      toast.error("Full name, house/street, and city are required");
      return;
    }
    if (!/^[1-9]\d{5}$/.test(nextAddress.postalCode.trim())) {
      toast.error("Enter a six-digit Indian pincode");
      return;
    }
    if (!/^(?:\+?91)?[6-9]\d{9}$/.test(nextAddress.phone.replace(/[\s()-]/g, ""))) {
      toast.error("Enter a valid Indian recipient mobile number");
      return;
    }

    const nextAddresses = nextAddress._id
      ? addresses.map((address) => (address._id === nextAddress._id ? nextAddress : address))
      : [...addresses, { ...nextAddress, isDefault: addresses.length === 0 }];

    if (!currentAddressSession()) return;
    try {
      const { data } = await updateCustomerProfileRequest({ addresses: nextAddresses });
      const current = currentAddressSession();
      if (!current) return;
      const saved = data.data.addresses || nextAddresses;
      dispatch(setCustomerAuthSession({ ...current, addresses: saved }));
      setAddresses(saved);
      setSelectedAddressId(nextAddress._id || saved[saved.length - 1]?._id || "");
      setQuoteAttempt((attempt) => attempt + 1);
      setAddressForm(null);
      toast.success("Address saved");
    } catch (error) {
      if (currentAddressSession())
        toast.error(error.response?.data?.message || "Unable to save address");
    }
  };

  /** Replace the saved addresses after removing the selected address. */
  const removeAddress = async (addressId) => {
    if (!currentAddressSession()) return;
    try {
      const { data } = await updateCustomerProfileRequest({
        addresses: addresses.filter((address) => address._id !== addressId),
      });
      const current = currentAddressSession();
      if (!current) return;
      const saved = data.data.addresses || [];
      dispatch(setCustomerAuthSession({ ...current, addresses: saved }));
      setAddresses(saved);
      setSelectedAddressId(saved[0]?._id || "");
    } catch (error) {
      if (currentAddressSession())
        toast.error(error.response?.data?.message || "Unable to remove address");
    }
  };

  /** Load and validate the gateway before creating an order or opening checkout. */
  const pay = async () => {
    if (paymentInProgress.current || !quote?.pricing.canCheckout) return;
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
      const selectedAddress = quote.shippingAddress;
      const razorpay = new Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "Fibio Wholesale",
        description: `${checkoutCount} item${checkoutCount === 1 ? "" : "s"}`,
        order_id: order.razorpayOrderId,
        prefill: { name: selectedAddress?.fullName || user?.name || "" },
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

  if (
    !authReady ||
    authStatus === "loading" ||
    (authStatus === "authenticated" && !quote && !quoteError && directCheckoutItem !== false)
  ) {
    return (
      <div className="flex justify-center py-32">
        <Loader2 className="size-5 animate-spin text-[#033936]" />
      </div>
    );
  }
  if (authStatus !== "authenticated") return null;
  if (quoteError || directCheckoutItem === false) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <p role="alert">{quoteError || "Select a product to use Buy now."}</p>
        <Button
          className="mt-4"
          onClick={() =>
            quoteError ? setQuoteAttempt((attempt) => attempt + 1) : router.push("/cart")
          }
        >
          {quoteError ? "Refresh checkout" : "Back to cart"}
        </Button>
        {quoteError && selectedAddressId && alternate?.key === quoteKey && alternate.available && (
          <Button
            variant="outline"
            onClick={() => setPaymentMethod(paymentMethod === "cod" ? "prepaid" : "cod")}
          >
            Switch to {paymentMethod === "cod" ? "online payment" : "Cash on Delivery"}
          </Button>
        )}
        {quoteError && selectedAddressId && (
          <Button className="mt-4" onClick={() => setSelectedAddressId("")}>
            Choose another address
          </Button>
        )}
      </div>
    );
  }
  if (!checkoutItems.length && !paymentReconciliation) {
    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <p className="font-medium">Your cart is empty.</p>
        <Button className="mt-4" onClick={() => router.push("/")}>
          Continue shopping
        </Button>
      </div>
    );
  }

  const deliveryAddresses = addresses.map((address) =>
    address._id === selectedAddressId && quote?.shippingAddress
      ? { ...address, ...quote.shippingAddress }
      : address
  );

  const openNewAddressForm = () => {
    setAddressForm({ ...EMPTY_ADDRESS, fullName: getDefaultFullName(user) });
  };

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
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-semibold">Delivery address</h1>
            <button
              className="inline-flex items-center gap-1 text-sm text-[#033936]"
              onClick={openNewAddressForm}
            >
              <Plus className="size-4" /> Add address
            </button>
          </div>
          {addressLoading ? (
            <Loader2 className="mt-8 size-5 animate-spin text-[#033936]" />
          ) : !addresses.length ? (
            <button
              className="mt-6 flex w-full items-center gap-3 rounded-lg border border-dashed p-4 text-left text-sm"
              onClick={openNewAddressForm}
            >
              <MapPin className="size-5 text-[#033936]" /> Add a delivery address
            </button>
          ) : (
            <div className="mt-5 grid gap-3">
              {deliveryAddresses.map((address) => (
                <div
                  key={address._id}
                  className={`rounded-lg border p-4 ${selectedAddressId === address._id ? "border-[#033936] ring-1 ring-[#033936]" : ""}`}
                >
                  <label className="flex cursor-pointer gap-3">
                    <input
                      type="radio"
                      checked={selectedAddressId === address._id}
                      onChange={() => setSelectedAddressId(address._id)}
                    />
                    <span className="min-w-0 text-sm">
                      <strong>{address.label || "Address"}</strong>
                      {address.fullName && (
                        <span className="mt-0.5 block font-medium text-foreground">
                          {address.fullName}
                        </span>
                      )}
                      <span className="mt-1 block text-muted-foreground">
                        {address.line1}
                        {address.line2 ? `, ${address.line2}` : ""}, {address.city}, {address.state}{" "}
                        - {address.postalCode}
                      </span>
                      <span className="block text-muted-foreground">
                        {address.country} · {address.phone}
                      </span>
                    </span>
                  </label>
                  <div className="mt-3 flex gap-3 pl-6 text-xs">
                    <button
                      className="inline-flex items-center gap-1 text-[#033936]"
                      onClick={() =>
                        setAddressForm({
                          ...EMPTY_ADDRESS,
                          ...address,
                          fullName: address.fullName || getDefaultFullName(user),
                        })
                      }
                    >
                      <Pencil className="size-3" /> Edit
                    </button>
                    <button
                      className="inline-flex items-center gap-1 text-destructive"
                      onClick={() => removeAddress(address._id)}
                    >
                      <Trash2 className="size-3" /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {addressForm && (
            <form
              onSubmit={saveAddress}
              className="mt-5 grid gap-3 rounded-lg border bg-muted/20 p-4"
            >
              {ADDRESS_FIELD_CONFIG.map(({ key, placeholder }) => (
                <input
                  key={key}
                  className="h-10 rounded-md border bg-background px-3 text-sm"
                  aria-label={placeholder}
                  placeholder={placeholder}
                  value={addressForm[key] || ""}
                  onChange={(event) =>
                    setAddressForm({ ...addressForm, [key]: event.target.value })
                  }
                />
              ))}
              <div className="flex gap-2">
                <Button type="submit">Save address</Button>
                <Button type="button" variant="outline" onClick={() => setAddressForm(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>

        <div className="h-fit rounded-lg border bg-card p-6">
          <h2 className="text-xl font-semibold">Order summary</h2>
          <fieldset className="mt-5 space-y-2">
            <legend className="font-semibold">Payment method</legend>
            {["prepaid", "cod"].map((value) => {
              const disabled =
                !selectedAddressId ||
                (value !== paymentMethod && !(alternate?.key === quoteKey && alternate.available));
              return (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="paymentMethod"
                    checked={paymentMethod === value}
                    disabled={disabled || isPaying}
                    onChange={() => setPaymentMethod(value)}
                  />
                  {value === "cod" ? "Cash on Delivery" : "Pay online with Razorpay"}
                  {disabled &&
                    value !== paymentMethod &&
                    (alternate?.key === quoteKey ? " (unavailable)" : " (checking)")}
                </label>
              );
            })}
            {quote.delivery && (
              <p className="text-sm">
                Delivery available{" "}
                {quote.delivery.options[0]?.estimatedDelivery &&
                  " · " + quote.delivery.options[0].estimatedDelivery}
              </p>
            )}
          </fieldset>
          <div className="mt-6 border-t pt-4">
            <PricingBreakdown
              pricing={quote.pricing}
              method={paymentMethod}
              shippingAvailable={Boolean(selectedAddressId)}
              checkout
            />
          </div>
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
            disabled={
              isPaying ||
              addressLoading ||
              !selectedAddressId ||
              !quote.pricing.canCheckout ||
              Boolean(paymentReconciliation)
            }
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
