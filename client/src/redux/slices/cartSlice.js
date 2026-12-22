import { createAsyncThunk, createSlice, isAnyOf } from "@reduxjs/toolkit";
import { toast } from "sonner";
import { clearAuth, clearCustomerAuth, customerSignOut } from "./customerAuthSlice";
import {
  getCartRequest,
  quoteGuestCartRequest,
  addToCartRequest,
  updateCartItemRequest,
  removeCartItemRequest,
  clearCartRequest,
  mergeCartRequest,
} from "@/services/storefront/cart";
import {
  getGuestCart,
  saveGuestCart,
  clearGuestCart,
  clearPendingCartMergeBatch,
  getOrCreatePendingCartMergeBatch,
  claimAndReconcilePendingCartBatch,
  withGuestCartLock,
} from "@/lib/guestStorage";

const MAX_CART_ITEMS = 100;
const initialState = {
  items: [],
  pricing: null,
  delivery: null,
  deliveryAddressId: "",
  paymentMethod: "prepaid",
  deliveryRevision: 0,
  status: "idle",
  error: null,
  revision: null,
  requests: {},
  guestRequest: null,
};

async function syncCustomerCart(getState, signal) {
  const customerId = getState().customerAuth.user?.id;
  let lastCart = null;
  for (let pass = 0; pass < 5; pass += 1) {
    if (signal.aborted || getState().customerAuth.user?.id !== customerId) break;
    const { batch, revisionAtStart, totalGuestCount } = await getOrCreatePendingCartMergeBatch(
      MAX_CART_ITEMS,
      customerId
    );
    if (!batch || signal.aborted || getState().customerAuth.user?.id !== customerId) break;
    const { data } = await mergeCartRequest(batch.items, batch.batchId, signal);
    lastCart = data.data;
    const { remaining, claimed } = await claimAndReconcilePendingCartBatch(batch.batchId);
    const skipped = lastCart.skippedItems || [];
    if (claimed && skipped.length && getState().customerAuth.user?.id === customerId) {
      const names = skipped
        .slice(0, 2)
        .map((item) => item.productName || "Item")
        .join(", ");
      toast.warning(`${skipped.length} unavailable cart item(s) skipped (${names}).`);
    }
    if (
      !remaining.length ||
      (totalGuestCount <= MAX_CART_ITEMS && revisionAtStart === batch.revision)
    ) {
      return lastCart;
    }
  }
  return lastCart ?? (await getCartRequest(signal)).data.data;
}

function cartRequest(type, request) {
  return createAsyncThunk(`cart/${type}`, async (arg, api) => {
    try {
      return await request(arg, api);
    } catch (error) {
      return api.rejectWithValue(
        error.response?.data?.message || error.message || "Unable to update the cart."
      );
    }
  });
}

export const fetchCart = cartRequest("fetch", (_, { getState, signal }) =>
  syncCustomerCart(getState, signal)
);
export const refreshCustomerCart = cartRequest(
  "refresh",
  async (_, { signal }) => (await getCartRequest(signal)).data.data
);
export const loadGuestCart = cartRequest("guestQuote", async (_, { signal }) => {
  const items = getGuestCart();
  if (!items.length) return { items, pricing: null };
  const { data } = await quoteGuestCartRequest(items.slice(0, MAX_CART_ITEMS), signal);
  return data.data;
});

export const updateGuestCart = cartRequest(
  "guestUpdate",
  async ({ type, variantId, quantity }, { dispatch, getState }) => {
    await withGuestCartLock(() => {
      if (getState().customerAuth.status === "authenticated") return;
      const items = getGuestCart();
      const existing = items.find((item) => item.variantId === variantId);
      if (type === "clear") {
        clearPendingCartMergeBatch();
        clearGuestCart();
        return;
      }
      if (type === "remove" || quantity === 0) {
        saveGuestCart(items.filter((item) => item.variantId !== variantId));
        return;
      }
      if (!existing && items.length >= MAX_CART_ITEMS) throw new Error("Your cart is full.");
      if (existing) existing.quantity = type === "add" ? existing.quantity + quantity : quantity;
      else items.push({ variantId, quantity });
      saveGuestCart(items);
    });
    const result = await dispatch(loadGuestCart()).unwrap();
    const unavailable = result.items.find(
      (item) => item.variantId === variantId && item.availability !== "available"
    );
    return { message: unavailable ? "The requested quantity is unavailable." : undefined };
  }
);

export const addToCart = cartRequest("add", async ({ variantId, quantity }, { signal }) => {
  const { data } = await addToCartRequest(variantId, quantity, signal);
  return { ...data.data, message: data.message };
});
export const updateCartItem = cartRequest("update", async ({ variantId, quantity }, { signal }) => {
  const { data } = await updateCartItemRequest(variantId, quantity, signal);
  return { ...data.data, message: data.message };
});
export const removeCartItem = cartRequest(
  "remove",
  async (variantId, { signal }) => (await removeCartItemRequest(variantId, signal)).data.data
);
export const clearCart = cartRequest(
  "clear",
  async (_, { signal }) => (await clearCartRequest(signal)).data.data
);

const customerRequests = [
  fetchCart,
  refreshCustomerCart,
  addToCart,
  updateCartItem,
  removeCartItem,
  clearCart,
];
const setCart = (state, payload) => {
  state.items = payload.items;
  state.pricing = payload.pricing;
  state.status = "succeeded";
  state.error = null;
};
function variantForRequest(action) {
  return (
    action.meta.arg?.variantId ?? (typeof action.meta.arg === "string" ? action.meta.arg : null)
  );
}

const cartSlice = createSlice({
  name: "cart",
  initialState,
  reducers: {
    selectDeliveryAddress(state, { payload }) {
      state.deliveryAddressId = payload;
      state.delivery = null;
    },
    selectPaymentMethod(state, { payload }) {
      state.paymentMethod = payload;
      state.delivery = null;
    },
    receiveDelivery(state, { payload }) {
      state.delivery = payload;
    },
    refreshDelivery(state) {
      state.deliveryRevision++;
      state.delivery = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(clearAuth, () => initialState)
      .addCase(clearCustomerAuth, () => initialState)
      .addCase(customerSignOut.fulfilled, () => initialState)
      .addCase(customerSignOut.rejected, () => initialState)
      .addCase(loadGuestCart.pending, (state, action) => {
        state.guestRequest = action.meta.requestId;
        state.status = "loading";
      })
      .addCase(loadGuestCart.fulfilled, (state, action) => {
        if (state.guestRequest !== action.meta.requestId) return;
        setCart(state, action.payload);
      })
      .addCase(loadGuestCart.rejected, (state, action) => {
        if (state.guestRequest !== action.meta.requestId) return;
        state.status = "failed";
        state.error = action.payload;
        state.pricing = null;
      })
      .addMatcher(
        isAnyOf(...customerRequests.map((request) => request.pending)),
        (state, action) => {
          state.guestRequest = null;
          state.requests[action.meta.requestId] = variantForRequest(action);
          if (state.revision === null) {
            state.items = [];
            state.pricing = null;
            state.status = "loading";
          }
        }
      )
      .addMatcher(
        isAnyOf(...customerRequests.map((request) => request.fulfilled)),
        (state, action) => {
          const { requestId } = action.meta;
          if (!Object.hasOwn(state.requests, requestId)) return;
          delete state.requests[requestId];
          if (state.revision !== null && action.payload.revision < state.revision) return;
          state.revision = action.payload.revision;
          setCart(state, action.payload);
        }
      )
      .addMatcher(
        isAnyOf(...customerRequests.map((request) => request.rejected)),
        (state, action) => {
          const { requestId } = action.meta;
          if (!Object.hasOwn(state.requests, requestId)) return;
          delete state.requests[requestId];
          state.error = action.payload;
          if (state.revision === null) state.status = "failed";
        }
      );
  },
});

export const { selectDeliveryAddress, selectPaymentMethod, receiveDelivery, refreshDelivery } =
  cartSlice.actions;
export const selectCartCount = (state) =>
  state.cart.items.reduce((sum, item) => sum + item.quantity, 0);
export default cartSlice.reducer;
