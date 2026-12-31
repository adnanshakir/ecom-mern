import { createAsyncThunk, createSlice, isAnyOf } from "@reduxjs/toolkit";
import { toast } from "sonner";
import {
  clearAuth,
  clearCustomerAuth,
  customerSignOut,
  restoreCustomerSession,
  setCustomerAuthSession,
} from "./customerAuthSlice";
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
  readGuestCart,
  saveGuestCart,
  clearGuestCart,
  getOrCreatePendingCartMergeBatch,
  claimAndReconcilePendingCartBatch,
  withGuestCartLock,
} from "@/lib/guestStorage";

const MAX_CART_ITEMS = 100;
const initialState = {
  items: [],
  pricing: null,
  eligibilityReasons: {},
  delivery: null,
  deliveryAddressId: "",
  paymentMethod: "prepaid",
  deliveryRevision: 0,
  status: "idle",
  error: null,
  revision: null,
  requests: {},
  requestSequence: 0,
  appliedSequence: 0,
  guestRequest: null,
  mergeBlocked: false,
};

async function syncCustomerCart(getState, signal) {
  const customerId = getState().customerAuth.user?.id;
  const authEpoch = getState().customerAuth.authEpoch;
  const isCurrentSession = () => {
    const current = getState().customerAuth;
    return current.authEpoch === authEpoch && current.user?.id === customerId && !signal.aborted;
  };
  let lastCart = null;
  for (let pass = 0; pass < 5; pass += 1) {
    if (!isCurrentSession()) break;
    const { batch } = await getOrCreatePendingCartMergeBatch(MAX_CART_ITEMS, customerId);
    if (!batch || !isCurrentSession()) break;
    try {
      const { data } = await mergeCartRequest(batch.items, batch.batchId, signal);
      lastCart = data.data;
    } catch (error) {
      if (error.response?.data?.code !== "CART_MERGE_CAPACITY") throw error;
      return { ...(await getCartRequest(signal)).data.data, mergeBlocked: true };
    }
    const { remaining, claimed } = await claimAndReconcilePendingCartBatch(batch.batchId);
    const skipped = lastCart.skippedItems || [];
    if (claimed && skipped.length && isCurrentSession()) {
      const names = skipped
        .slice(0, 2)
        .map((item) => item.productName || "Item")
        .join(", ");
      toast.warning(`${skipped.length} unavailable cart item(s) skipped (${names}).`);
    }
    if (!remaining.length) return lastCart;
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
const quoteGuestCart = createAsyncThunk(
  "cart/guestQuote",
  async ({ snapshot }, { signal, rejectWithValue }) => {
    if (!snapshot.ok) return rejectWithValue("Unable to read the guest cart.");
    if (!snapshot.items.length) return { items: [], pricing: null };
    try {
      const { data } = await quoteGuestCartRequest(snapshot.items.slice(0, MAX_CART_ITEMS), signal);
      return data.data;
    } catch (error) {
      return rejectWithValue(
        error.response?.data?.message || error.message || "Unable to refresh cart prices."
      );
    }
  },
  {
    condition: ({ authEpoch }, { getState }) => {
      const auth = getState().customerAuth;
      return !auth.user && auth.status !== "authenticated" && auth.authEpoch === authEpoch;
    },
  }
);

export const loadGuestCart = (authEpoch) => (dispatch, getState) =>
  dispatch(
    quoteGuestCart({
      authEpoch: authEpoch ?? getState().customerAuth.authEpoch,
      snapshot: readGuestCart(),
    })
  );

export const updateGuestCart = cartRequest(
  "guestUpdate",
  async ({ type, variantId, quantity }, { dispatch, getState }) => {
    const { authEpoch } = getState().customerAuth;
    const written = await withGuestCartLock(() => {
      const auth = getState().customerAuth;
      if (auth.user || auth.status === "authenticated" || auth.authEpoch !== authEpoch) return null;
      const writeOptions = { notify: false };
      if (type === "clear") return clearGuestCart(writeOptions);

      const { ok, items } = readGuestCart();
      if (!ok) throw new Error("Unable to read the guest cart.");
      const existing = items.find((item) => item.variantId === variantId);
      if (type === "remove" || quantity === 0) {
        return saveGuestCart(
          items.filter((item) => item.variantId !== variantId),
          writeOptions
        );
      }
      if (!existing && items.length >= MAX_CART_ITEMS) throw new Error("Your cart is full.");
      if (existing) existing.quantity = type === "add" ? existing.quantity + quantity : quantity;
      else items.push({ variantId, quantity });
      return saveGuestCart(items, writeOptions);
    });
    if (written === null) return { cancelled: true };
    if (!written) throw new Error("Unable to save the guest cart.");

    await dispatch(loadGuestCart(authEpoch));
    return { saved: true };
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
  state.eligibilityReasons = payload.eligibilityReasons ?? {};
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
    },
    selectPaymentMethod(state, { payload }) {
      if (state.paymentMethod === payload) return;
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
      .addCase(restoreCustomerSession.fulfilled, (state, action) => {
        if (action.payload) state.guestRequest = null;
      })
      .addCase(setCustomerAuthSession, (state, action) => {
        if (action.payload) state.guestRequest = null;
      })
      .addCase(updateGuestCart.pending, (state, action) => {
        state.requests[action.meta.requestId] = { variantId: variantForRequest(action) };
      })
      .addCase(quoteGuestCart.pending, (state, action) => {
        state.guestRequest = action.meta.requestId;
        state.status = "loading";
        state.error = null;
        if (!action.meta.arg.snapshot.ok) return;
        const stored = action.meta.arg.snapshot.items;
        const previous = new Map(state.items.map((item) => [item.variantId, item]));
        state.items = stored.map((item) => ({ ...previous.get(item.variantId), ...item }));
        state.pricing = null;
        state.eligibilityReasons = {};
      })
      .addCase(quoteGuestCart.fulfilled, (state, action) => {
        if (state.guestRequest !== action.meta.requestId) return;
        setCart(state, action.payload);
      })
      .addCase(quoteGuestCart.rejected, (state, action) => {
        if (state.guestRequest !== action.meta.requestId) return;
        state.status = "failed";
        state.error = action.payload;
        state.pricing = null;
      })
      .addMatcher(updateGuestCart.settled, (state, action) => {
        delete state.requests[action.meta.requestId];
      })
      .addMatcher(
        isAnyOf(...customerRequests.map((request) => request.pending)),
        (state, action) => {
          state.guestRequest = null;
          state.requestSequence += 1;
          state.requests[action.meta.requestId] = {
            variantId: variantForRequest(action),
            sequence: state.requestSequence,
          };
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
          const { sequence } = state.requests[requestId];
          delete state.requests[requestId];
          const { revision } = action.payload;
          if (state.revision !== null && revision < state.revision) return;
          if (fetchCart.fulfilled.match(action))
            state.mergeBlocked = Boolean(action.payload.mergeBlocked);
          if (revision === state.revision && sequence < state.appliedSequence) return;
          state.revision = revision;
          state.appliedSequence = sequence;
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
