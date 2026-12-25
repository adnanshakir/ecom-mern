import mongoose from "mongoose";
import User from "../../models/admin/user.model.js";
import RefreshToken, { REFRESH_GRACE_MS } from "../../models/admin/refreshToken.model.js";
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiryDate,
  hashToken,
} from "../../utils/token.js";
import ApiError from "../../utils/apiError.js";
import { config } from "../../config/config.js";

const ADMIN_COOKIE_NAME = "refreshToken";
const publicUser = ({ _id, name, email, role }) => ({ id: _id, name, email, role });

const isNonEmptyString = (val) => typeof val === "string" && val.trim().length > 0;

const isTransactionsUnsupportedError = (err) =>
  err?.code === 20 ||
  err?.codeName === "IllegalOperation" ||
  /Transaction numbers are only allowed on a replica set member or mongos/i.test(
    err?.message || ""
  );

// Match any revocation for this user at or after tokenDoc.revokedAt, using _id to break same-ms ties
// so an earlier token replaced in the same millisecond before tokenDoc existed cannot trigger false positives.
const findLaterRevocation = (userId, tokenDoc, reasons) =>
  RefreshToken.findOne({
    user: userId,
    revokedReason: { $in: reasons },
    $or: [
      { revokedAt: { $gt: tokenDoc.revokedAt } },
      { revokedAt: tokenDoc.revokedAt, _id: { $gt: tokenDoc._id } },
    ],
  })
    .sort({ revokedAt: -1, _id: -1 })
    .select("revokedReason")
    .lean();

// Best-effort compensation when transactions are unavailable; does not resolve concurrent-login races.
const restoreClaimedToken = (tokenId, candidateId) =>
  RefreshToken.updateOne(
    { _id: tokenId, revoked: true, revokedReason: "rotated", replacedBy: candidateId },
    {
      $set: { revoked: false },
      $unset: { revokedReason: "", revokedAt: "", replacedBy: "", rotationPending: "" },
    }
  ).catch(() => {});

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

    const sessionId = new mongoose.Types.ObjectId();
    const accessToken = generateAccessToken(user, sessionId);
    const refreshToken = generateRefreshToken();

    const startLoginSession = async (session) => {
      const now = new Date();
      const activeUser = await User.updateOne(
        { _id: user._id, isActive: true, password: user.password },
        { $set: { lastLogin: now } },
        { session }
      );
      if (!activeUser.matchedCount) throw new ApiError(401, "Invalid email or password");

      await RefreshToken.updateMany(
        { user: user._id, revoked: false },
        { $set: { revoked: true, revokedReason: "replaced", revokedAt: now } },
        { session }
      );
      await RefreshToken.create(
        [
          {
            user: user._id,
            sessionId,
            token: hashToken(refreshToken),
            expiresAt: getRefreshTokenExpiryDate(),
          },
        ],
        { session }
      );
    };

    try {
      try {
        await mongoose.connection.transaction(startLoginSession);
      } catch (err) {
        if (!isTransactionsUnsupportedError(err)) throw err;
        await startLoginSession();
      }
    } catch (err) {
      if (err.code === 11000) {
        throw new ApiError(409, "Another login is in progress. Please try again.");
      }
      throw err;
    }

    res.cookie(ADMIN_COOKIE_NAME, refreshToken, config.cookieOptions);

    res.status(200).json({
      success: true,
      message: "Login successful",
      data: {
        accessToken,
        user: publicUser(user),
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

    if (isNonEmptyString(rawToken)) {
      const tokenHash = hashToken(rawToken);
      const now = new Date();
      const revokedDirect = await RefreshToken.findOneAndUpdate(
        { token: tokenHash, revoked: false },
        { $set: { revoked: true, revokedReason: "logout", revokedAt: now } }
      );

      if (!revokedDirect) {
        const existing = await RefreshToken.findOne({ token: tokenHash });
        if (existing?.revokedReason === "rotated" && existing.revokedAt) {
          const replacedSince = await findLaterRevocation(existing.user, existing, ["replaced"]);
          if (!replacedSince && existing.replacedBy) {
            let previousId = existing._id;
            let nextId = existing.replacedBy;
            const visited = new Set([existing._id.toString()]);
            while (nextId && !visited.has(nextId.toString())) {
              visited.add(nextId.toString());
              // Prevent standalone rotation from publishing its successor during logout.
              await RefreshToken.updateOne(
                { _id: previousId, rotationPending: true, revokedReason: "rotated" },
                {
                  $set: { revokedReason: "logout", revokedAt: now },
                  $unset: { rotationPending: "" },
                }
              );
              const successor = await RefreshToken.findOneAndUpdate(
                { _id: nextId, user: existing.user, revoked: false },
                { $set: { revoked: true, revokedReason: "logout", revokedAt: now } }
              );
              if (successor) break;

              const nextDoc = await RefreshToken.findOne({
                _id: nextId,
                user: existing.user,
              })
                .select("revokedReason replacedBy")
                .lean();

              if (nextDoc?.revokedReason !== "rotated") break;
              previousId = nextId;
              nextId = nextDoc.replacedBy;
            }
          }
        }
      }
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
    if (!isNonEmptyString(raw)) return rejectSession(res, "SESSION_INVALID");

    const stored = await RefreshToken.findOne({ token: hashToken(raw) });
    if (!stored || stored.expiresAt <= new Date()) {
      return rejectSession(res, "SESSION_INVALID");
    }
    const sessionId = stored.sessionId || stored._id;

    let claimed = null;
    let user = null;
    let newRefreshToken = null;

    // Claim T1 and create its successor T2 atomically in one replica-set transaction.
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        claimed = null;
        user = null;
        newRefreshToken = null;

        const candidateId = new mongoose.Types.ObjectId();
        const candidateRawToken = generateRefreshToken();

        const doc = await RefreshToken.findOneAndUpdate(
          { _id: stored._id, revoked: false },
          {
            $set: {
              revoked: true,
              revokedReason: "rotated",
              revokedAt: new Date(),
              replacedBy: candidateId,
            },
          },
          { session }
        );

        if (!doc) {
          return;
        }

        const foundUser = await User.findById(doc.user).session(session);
        if (!foundUser || !foundUser.isActive) {
          const abortErr = new Error("INACTIVE_OR_MISSING_USER");
          abortErr._abortInactive = true;
          throw abortErr;
        }

        await RefreshToken.create(
          [
            {
              _id: candidateId,
              user: foundUser._id,
              sessionId,
              token: hashToken(candidateRawToken),
              expiresAt: getRefreshTokenExpiryDate(),
            },
          ],
          { session }
        );

        claimed = doc;
        user = foundUser;
        newRefreshToken = candidateRawToken;
      });
    } catch (err) {
      if (err?._abortInactive) {
        return rejectSession(res, "SESSION_INVALID");
      }
      if (err?.code === 11000) {
        return rejectSession(res, "SESSION_REPLACED");
      }
      if (!isTransactionsUnsupportedError(err)) {
        throw err;
      }

      // Fallback when transactions are unavailable (e.g. standalone MongoDB in local dev).
      const candidateId = new mongoose.Types.ObjectId();
      const candidateRawToken = generateRefreshToken();

      claimed = await RefreshToken.findOneAndUpdate(
        { _id: stored._id, revoked: false },
        {
          $set: {
            revoked: true,
            revokedReason: "rotated",
            revokedAt: new Date(),
            replacedBy: candidateId,
            rotationPending: true,
          },
        }
      );

      if (claimed) {
        let foundUser;
        try {
          foundUser = await User.findById(claimed.user);
        } catch (userErr) {
          await restoreClaimedToken(claimed._id, candidateId);
          throw userErr;
        }

        if (!foundUser || !foundUser.isActive) {
          return rejectSession(res, "SESSION_INVALID");
        }

        try {
          await RefreshToken.create({
            _id: candidateId,
            user: foundUser._id,
            sessionId,
            token: hashToken(candidateRawToken),
            expiresAt: getRefreshTokenExpiryDate(),
          });
          const finished = await RefreshToken.updateOne(
            { _id: claimed._id, rotationPending: true, revokedReason: "rotated" },
            { $unset: { rotationPending: "" } }
          );
          if (!finished.modifiedCount) {
            await RefreshToken.updateOne(
              { _id: candidateId, revoked: false },
              { $set: { revoked: true, revokedReason: "logout", revokedAt: new Date() } }
            );
            return rejectSession(res, "SESSION_INVALID");
          }
          user = foundUser;
          newRefreshToken = candidateRawToken;
        } catch (createErr) {
          if (createErr?.code === 11000) {
            return rejectSession(res, "SESSION_REPLACED");
          }
          await restoreClaimedToken(claimed._id, candidateId);
          throw createErr;
        }
      }
    } finally {
      await session.endSession();
    }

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

      // A newer login or logout may land inside the grace window; a rotated token must not outlive either.
      const revokedSince = await findLaterRevocation(stored.user, fresh, ["replaced", "logout"]);
      if (revokedSince) {
        return rejectSession(
          res,
          revokedSince.revokedReason === "replaced" ? "SESSION_REPLACED" : "SESSION_INVALID"
        );
      }

      const graceUser = await User.findById(stored.user);
      if (!graceUser || !graceUser.isActive) {
        return rejectSession(res, "SESSION_INVALID");
      }

      // In grace: return a NEW ACCESS TOKEN ONLY without overwriting the cookie
      // that the winning request already updated.
      const newAccessToken = generateAccessToken(graceUser, sessionId);
      return res.status(200).json({
        success: true,
        data: { accessToken: newAccessToken, user: publicUser(graceUser) },
      });
    }

    res.cookie(ADMIN_COOKIE_NAME, newRefreshToken, config.cookieOptions);

    const newAccessToken = generateAccessToken(user, sessionId);

    res.status(200).json({
      success: true,
      data: { accessToken: newAccessToken, user: publicUser(user) },
    });
  } catch (err) {
    next(err);
  }
};
