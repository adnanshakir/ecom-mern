import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import { decodeJwtPayload } from "@/lib/jwt";
import {
  loginRequest,
  refreshRequest,
  logoutRequest,
  registerRequest,
} from "@/services/admin/auth";

// Access token lives only in Redux (in-memory) — never localStorage.
// It's lost on refresh and recovered via refreshAccessToken() on app mount.
const initialState = {
  user: null,
  accessToken: null,
  status: "idle", // idle | loading | authenticated | unauthenticated
  error: null,
  authReady: false,
  authEpoch: 0,
  sessionEndReason: null, // null | "SESSION_REPLACED" | "SERVER_UNREACHABLE"
  registerStatus: "idle", // idle | loading | succeeded | failed
  registerError: null,
};

export const login = createAsyncThunk(
  "auth/login",
  async ({ email, password }, { rejectWithValue }) => {
    try {
      const { data } = await loginRequest({ email, password });
      return data.data; // { accessToken, user }
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Unable to log in");
    }
  }
);

export const refreshAccessToken = createAsyncThunk(
  "auth/refresh",
  async (_, { getState, rejectWithValue }) => {
    const epoch = getState().auth.authEpoch;
    try {
      const { data } = await refreshRequest();
      return { ...data.data, epoch }; // { accessToken, epoch }
    } catch (err) {
      return rejectWithValue({
        status: err.response?.status,
        code: err.response?.data?.code,
        message: err.response?.data?.message || "Session expired",
        epoch,
      });
    }
  }
);

export const logout = createAsyncThunk("auth/logout", async (_, { rejectWithValue }) => {
  try {
    await logoutRequest();
  } catch (err) {
    return rejectWithValue(err.response?.data?.message || "Logout failed");
  }
});

// super_admin only — creates another user. Doesn't touch the current session.
export const registerUser = createAsyncThunk(
  "auth/register",
  async ({ name, email, password, role }, { rejectWithValue }) => {
    try {
      const { data } = await registerRequest({
        name,
        email,
        password,
        role,
      });
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Unable to register user");
    }
  }
);

const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    clearRegisterStatus: (state) => {
      state.registerStatus = "idle";
      state.registerError = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(login.pending, (state) => {
        state.status = "loading";
        state.error = null;
        state.sessionEndReason = null;
        state.authEpoch += 1;
      })
      .addCase(login.fulfilled, (state, action) => {
        state.status = "authenticated";
        state.accessToken = action.payload.accessToken;
        state.user = action.payload.user;
        state.authReady = true;
        state.error = null;
        state.sessionEndReason = null;
      })
      .addCase(login.rejected, (state, action) => {
        state.status = "unauthenticated";
        state.error = action.payload;
        state.authReady = true;
      })
      .addCase(refreshAccessToken.pending, (state) => {
        // Only enter "loading" during initial session hydration so silent
        // background refreshes don't unmount active admin pages.
        if (!state.authReady && state.status === "idle") {
          state.status = "loading";
        }
      })
      .addCase(refreshAccessToken.fulfilled, (state, action) => {
        if (action.payload?.epoch !== state.authEpoch) {
          return;
        }
        state.status = "authenticated";
        state.accessToken = action.payload.accessToken;
        state.authReady = true;
        state.error = null;
        state.sessionEndReason = null;

        // Recover role/id/name from the JWT so role-gated UI works even
        // though /refresh doesn't return the full user object.
        const decoded = decodeJwtPayload(action.payload.accessToken);
        if (decoded) {
          state.user = {
            ...state.user,
            id: decoded.id || decoded._id || state.user?.id,
            role: decoded.role || state.user?.role,
            name: decoded.name || state.user?.name,
          };
        }
      })
      .addCase(refreshAccessToken.rejected, (state, action) => {
        const payload = action.payload;
        if (payload?.epoch !== state.authEpoch) {
          return;
        }
        const status = payload?.status;
        // Keep active session intact if a background refresh hits transient 429/5xx/network errors.
        if (state.accessToken && status !== 401) {
          return;
        }
        state.status = "unauthenticated";
        state.accessToken = null;
        state.user = null;
        state.authReady = true;
        state.sessionEndReason =
          payload?.code === "SESSION_REPLACED"
            ? "SESSION_REPLACED"
            : status === 401
              ? null
              : "SERVER_UNREACHABLE";
      })
      .addCase(logout.pending, (state) => {
        state.authEpoch += 1;
      })
      // Keep sessionEndReason intact (login.pending/fulfilled reset it) so a logout
      // dispatched after SESSION_REPLACED doesn't wipe the login notice.
      .addCase(logout.fulfilled, (state) => {
        state.authEpoch += 1;
        state.status = "unauthenticated";
        state.accessToken = null;
        state.user = null;
        state.authReady = true;
        state.error = null;
      })
      .addCase(logout.rejected, (state) => {
        state.authEpoch += 1;
        state.status = "unauthenticated";
        state.accessToken = null;
        state.user = null;
        state.authReady = true;
        state.error = null;
      })
      .addCase(registerUser.pending, (state) => {
        state.registerStatus = "loading";
        state.registerError = null;
      })
      .addCase(registerUser.fulfilled, (state) => {
        state.registerStatus = "succeeded";
      })
      .addCase(registerUser.rejected, (state, action) => {
        state.registerStatus = "failed";
        state.registerError = action.payload;
      });
  },
});

export const { clearRegisterStatus } = authSlice.actions;
export default authSlice.reducer;
