import jwt from "jsonwebtoken";
import crypto from "crypto";
import { config } from "../config/config.js";

export const getRefreshTokenExpiryDate = () => {
  const days = parseInt(config.jwtSecret.refreshExpiry); // "7d" -> 7
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
};

export const generateAccessToken = (user, sessionId) => {
  return jwt.sign(
    {
      id: user._id.toString(),
      role: user.role,
      name: user.name,
      ...(sessionId && { sid: String(sessionId) }),
    },
    config.jwtSecret.secret,
    { expiresIn: config.jwtSecret.accessExpiry, algorithm: "HS256" }
  );
};

export const generateRefreshToken = () => {
  return crypto.randomBytes(40).toString("hex");
};

// Hash refresh tokens with SHA-256 before storing or querying in MongoDB so a DB leak cannot hijack active sessions.
export const hashToken = (raw) => crypto.createHash("sha256").update(raw).digest("hex");
