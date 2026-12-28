import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import { authClient } from "@/lib/authClient";

/**
 * Converts any Date instances in a user object to ISO strings
 * so that the entire object is serializable for Redux.
 */
const serializeUser = (user) => {
  if (!user) return user;
  const serialized = { ...user };
  for (const key of Object.keys(serialized)) {
    if (serialized[key] instanceof Date) {
      serialized[key] = serialized[key].toISOString();
    }
  }
  return serialized;
};

const initialState = {
  user: null,
  status: "idle", // idle | loading | authenticated | unauthenticated
  error: null,
  authReady: false,
  authEpoch: 0,
  restorationRequest: null,
};

/**
 * Restores session on application load or post-auth verification.
 * Queries Better Auth session cookie.
 */
export const restoreCustomerSession = createAsyncThunk(
  "customerAuth/restoreSession",
  async (_, { rejectWithValue }) => {
    try {
      const { data, error } = await authClient.getSession();
      if (error) {
        return rejectWithValue(error.message || "Failed to restore session");
      }
      if (!data?.session || !data?.user || data.user.isActive === false) {
        return null;
      }
      return serializeUser(data.user);
    } catch (err) {
      return rejectWithValue(err.message || "Failed to restore session");
    }
  },
  { condition: (_, { getState }) => !getState().customerAuth.restorationRequest }
);

export const customerSignOut = createAsyncThunk(
  "customerAuth/signOut",
  async (_, { getState, rejectWithValue }) => {
    const owner = getState().customerAuth.user?.id;
    try {
      const { error } = await authClient.signOut();
      if (error) return rejectWithValue(error.message || "Sign out failed");
    } catch (err) {
      return rejectWithValue(err.message || "Sign out failed");
    }
    if (owner) sessionStorage.removeItem("delivery-address:" + owner);
    return true;
  },
  { condition: (_, { getState }) => getState().customerAuth.status !== "signingOut" }
);

const customerAuthSlice = createSlice({
  name: "customerAuth",
  initialState,
  reducers: {
    clearAuth: (state) => {
      state.user = null;
      state.status = "unauthenticated";
      state.authReady = true;
      state.error = null;
      state.authEpoch += 1;
      state.restorationRequest = null;
    },
    clearCustomerAuth: (state) => {
      state.user = null;
      state.status = "unauthenticated";
      state.authReady = true;
      state.error = null;
      state.authEpoch += 1;
      state.restorationRequest = null;
    },
    setCustomerAuthSession: (state, action) => {
      if (state.user?.id !== action.payload?.id) state.authEpoch += 1;
      state.user = serializeUser(action.payload);
      state.status = action.payload ? "authenticated" : "unauthenticated";
      state.authReady = true;
      state.error = null;
      state.restorationRequest = null;
    },
  },
  extraReducers: (builder) => {
    builder
      // restoreCustomerSession
      .addCase(restoreCustomerSession.pending, (state, action) => {
        state.restorationRequest = action.meta.requestId;
        state.status = "loading";
      })
      .addCase(restoreCustomerSession.fulfilled, (state, action) => {
        if (state.restorationRequest !== action.meta.requestId) return;
        state.restorationRequest = null;
        if (state.user?.id !== action.payload?.id) state.authEpoch += 1;
        if (action.payload) {
          state.user = action.payload;
          state.status = "authenticated";
        } else {
          state.user = null;
          state.status = "unauthenticated";
        }
        state.authReady = true;
      })
      .addCase(restoreCustomerSession.rejected, (state, action) => {
        if (state.restorationRequest !== action.meta.requestId) return;
        state.restorationRequest = null;
        state.status = state.user ? "authenticated" : "unauthenticated";
        state.authReady = true;
      })
      .addCase(customerSignOut.pending, (state) => {
        state.status = "signingOut";
        state.authEpoch += 1;
        state.restorationRequest = null;
      })
      .addCase(customerSignOut.fulfilled, (state) => {
        state.user = null;
        state.status = "unauthenticated";
        state.authReady = true;
        state.authEpoch += 1;
        state.restorationRequest = null;
        state.error = null;
      })
      .addCase(customerSignOut.rejected, (state) => {
        if (state.status === "signingOut")
          state.status = state.user ? "authenticated" : "unauthenticated";
      });
  },
});

export const { clearAuth, clearCustomerAuth, setCustomerAuthSession } = customerAuthSlice.actions;

// Aliases for backwards compatibility during migration if needed
export const customerLogout = customerSignOut;

export default customerAuthSlice.reducer;
