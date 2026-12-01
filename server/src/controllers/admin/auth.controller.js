import User from "../../models/admin/user.model.js";
import RefreshToken from "../../models/admin/refreshToken.model.js";
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiryDate,
  hashToken,
} from "../../utils/token.js";
import ApiError from "../../utils/apiError.js";
import { config } from "../../config/config.js";

const ADMIN_COOKIE_NAME = "refreshToken";
const REFRESH_GRACE_MS = 10_000; // only covers duplicate refreshes from the same browser (two tabs, StrictMode)

const getClearCookieOptions = () => {
  const { httpOnly, secure, sameSite, path } = config.cookieOptions;
  return { httpOnly, secure, sameSite, path };
};

// Every 401 from refresh clears the dead cookie, with the same attributes it was set with
const rejectSession = (res, code, message = "Session ended") => {
  res.clearCookie(ADMIN_COOKIE_NAME, getClearCookieOptions());
  throw new ApiError(401, message, code);
};

// ---------------- REGISTER (Super Admin only) ----------------
export const register = async (req, res, next) => {
  try {
    const { name, email, password, role } = req.body;

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      throw new ApiError(409, "Email already in use");
    }

    const user = await User.create({ name, email, password, role });

    res.status(201).json({
      success: true,
      message: "User registered successfully",
      data: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
  } catch (err) {
    next(err);
  }
};

// ---------------- LOGIN ----------------
export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email }).select("+password");
    if (!user) throw new ApiError(401, "Invalid email or password");
    if (!user.isActive) throw new ApiError(403, "This account has been deactivated");

    const isMatch = await user.comparePassword(password);
    if (!isMatch) throw new ApiError(401, "Invalid email or password");

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken();

    // Revoke all previous active tokens for this user before issuing a new one
    // so only one active admin session exists per user across devices.
    await RefreshToken.updateMany(
      { user: user._id, revoked: false },
      { $set: { revoked: true, revokedReason: "replaced", revokedAt: new Date() } }
    );

    try {
      await RefreshToken.create({
        user: user._id,
        token: hashToken(refreshToken),
        expiresAt: getRefreshTokenExpiryDate(),
      });
    } catch (err) {
      if (err.code === 11000) {
        throw new ApiError(409, "Another login is in progress. Please try again.");
      }
      throw err;
    }

    user.lastLogin = new Date();
    await user.save();

    res.cookie(ADMIN_COOKIE_NAME, refreshToken, config.cookieOptions);

    res.status(200).json({
      success: true,
      message: "Login successful",
      data: {
        accessToken,
        user: { id: user._id, name: user.name, email: user.email, role: user.role },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ---------------- LOGOUT ----------------
export const logout = async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[ADMIN_COOKIE_NAME];

    if (rawToken) {
      await RefreshToken.findOneAndUpdate(
        { token: hashToken(rawToken), revoked: false },
        { $set: { revoked: true, revokedReason: "logout", revokedAt: new Date() } }
      );
    }

    res.clearCookie(ADMIN_COOKIE_NAME, getClearCookieOptions());
    res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (err) {
    next(err);
  }
};

// ---------------- REFRESH ----------------
export const refresh = async (req, res, next) => {
  try {
    const raw = req.cookies?.[ADMIN_COOKIE_NAME];
    if (!raw) return rejectSession(res, "SESSION_INVALID");

    const stored = await RefreshToken.findOne({ token: hashToken(raw) });
    if (!stored || stored.expiresAt <= new Date()) {
      return rejectSession(res, "SESSION_INVALID");
    }

    // Atomic claim: only one concurrent request can win
    const claimed = await RefreshToken.findOneAndUpdate(
      { _id: stored._id, revoked: false },
      { $set: { revoked: true, revokedReason: "rotated", revokedAt: new Date() } }
    );

    if (!claimed) {
      const fresh = await RefreshToken.findById(stored._id);
      // Grace ONLY for a token that was just rotated. A "replaced" or "logout" token
      // must never get grace, otherwise a kicked-out device stays logged in.
      const inGrace =
        fresh?.revokedReason === "rotated" &&
        fresh.revokedAt &&
        Date.now() - fresh.revokedAt.getTime() < REFRESH_GRACE_MS;

      if (!inGrace) {
        return rejectSession(
          res,
          fresh?.revokedReason === "replaced" ? "SESSION_REPLACED" : "SESSION_INVALID"
        );
      }

      // A newer login may land inside the grace window; a rotated token must not outlive a session replacement.
      const replacedSince = await RefreshToken.exists({
        user: stored.user,
        revokedReason: "replaced",
        revokedAt: { $gte: fresh.revokedAt },
      });
      if (replacedSince) return rejectSession(res, "SESSION_REPLACED");

      const user = await User.findById(stored.user);
      if (!user || !user.isActive) {
        return rejectSession(res, "SESSION_INVALID");
      }

      // In grace: return a NEW ACCESS TOKEN ONLY without overwriting the cookie
      // that the winning request already updated.
      const newAccessToken = generateAccessToken(user);
      return res.status(200).json({
        success: true,
        data: { accessToken: newAccessToken },
      });
    }

    const user = await User.findById(claimed.user);
    if (!user || !user.isActive) {
      return rejectSession(res, "SESSION_INVALID");
    }

    const newRefreshToken = generateRefreshToken();
    try {
      await RefreshToken.create({
        user: user._id,
        token: hashToken(newRefreshToken),
        expiresAt: getRefreshTokenExpiryDate(),
      });
    } catch (err) {
      if (err.code === 11000) {
        return rejectSession(res, "SESSION_REPLACED");
      }
      throw err;
    }

    res.cookie(ADMIN_COOKIE_NAME, newRefreshToken, config.cookieOptions);

    const newAccessToken = generateAccessToken(user);

    res.status(200).json({
      success: true,
      data: { accessToken: newAccessToken },
    });
  } catch (err) {
    next(err);
  }
};
