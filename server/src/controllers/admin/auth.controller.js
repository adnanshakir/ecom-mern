import User from "../../models/admin/user.model.js";
import RefreshToken from "../../models/admin/refreshToken.model.js";
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiryDate,
} from "../../utils/token.js";
import ApiError from "../../utils/apiError.js";
import { config } from "../../config/config.js";
import mongoose from "mongoose";

const ADMIN_COOKIE_NAME = "refreshToken";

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

    await mongoose.connection.transaction(async (session) => {
      const activeUser = await User.updateOne(
        { _id: user._id, isActive: true, password: user.password },
        { $set: { lastLogin: new Date() } },
        { session }
      );
      if (!activeUser.matchedCount) throw new ApiError(401, "Invalid email or password");

      await RefreshToken.updateMany(
        { user: user._id, revoked: false },
        { revoked: true },
        { session }
      );
      await RefreshToken.create(
        [
          {
            user: user._id,
            sessionId: new mongoose.Types.ObjectId(),
            token: refreshToken,
            expiresAt: getRefreshTokenExpiryDate(),
          },
        ],
        { session }
      );
    });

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
    const rawToken = req.cookies[ADMIN_COOKIE_NAME];

    if (rawToken) {
      await mongoose.connection.transaction(async (session) => {
        const stored = await RefreshToken.findOneAndUpdate(
          { token: rawToken, expiresAt: { $gt: new Date() } },
          { $set: { revoked: true } },
          { session }
        );
        if (!stored) return;
        await RefreshToken.updateMany(
          { user: stored.user, sessionId: stored.sessionId ?? stored._id, revoked: false },
          { revoked: true },
          { session }
        );
      });
    }

    const { maxAge: _maxAge, ...clearOptions } = config.cookieOptions;
    res.clearCookie(ADMIN_COOKIE_NAME, clearOptions);
    res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (err) {
    next(err);
  }
};

// ---------------- REFRESH ----------------
export const refresh = async (req, res, next) => {
  try {
    const rawToken = req.cookies[ADMIN_COOKIE_NAME];
    if (!rawToken) throw new ApiError(401, "No refresh token provided");

    const newRefreshToken = generateRefreshToken();
    const user = await mongoose.connection.transaction(async (session) => {
      const storedToken = await RefreshToken.findOneAndUpdate(
        { token: rawToken, revoked: false, expiresAt: { $gt: new Date() } },
        { $set: { revoked: true } },
        { session }
      );
      if (!storedToken) throw new ApiError(401, "Invalid or expired refresh token");

      const activeUser = await User.findOne({ _id: storedToken.user, isActive: true }).session(
        session
      );
      if (!activeUser) throw new ApiError(401, "User not found or inactive");

      await RefreshToken.create(
        [
          {
            user: activeUser._id,
            sessionId: storedToken.sessionId ?? storedToken._id,
            token: newRefreshToken,
            expiresAt: getRefreshTokenExpiryDate(),
          },
        ],
        { session }
      );
      return activeUser;
    });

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
