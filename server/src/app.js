import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { config } from "./config/config.js";
import { getCustomerAuthHandler } from "./config/customerAuth.js";

// Admin routes
import authRoutes from "./routes/admin/auth.routes.js";
import brandRoutes from "./routes/admin/brand.routes.js";
import categoryRoutes from "./routes/admin/category.routes.js";
import productRoutes from "./routes/admin/product.routes.js";
import dashboardRoutes from "./routes/admin/dashboard.routes.js";
import imageRoutes from "./routes/admin/image.routes.js";
import inventoryRoutes from "./routes/admin/inventory.routes.js";
import userRoutes from "./routes/admin/user.routes.js";
import bannerRoutes from "./routes/admin/banner.routes.js";
import orderRoutes from "./routes/admin/order.routes.js";
import notificationRoutes from "./routes/admin/notification.routes.js";
import notificationTemplateRoutes from "./routes/admin/notificationTemplate.routes.js";

// Customer routes
import publicRoutes from "./routes/customer/public.routes.js";
import cartRoutes from "./routes/customer/cart.routes.js";
import wishlistRoutes from "./routes/customer/wishlist.routes.js";
import reviewRoutes from "./routes/customer/review.routes.js";
import customerImageRoutes from "./routes/customer/customerImage.routes.js";
import profileRoutes from "./routes/customer/profile.routes.js";
import paymentRoutes from "./routes/customer/payment.routes.js";
import deviceRoutes from "./routes/customer/device.routes.js";
import { activeTicker } from "./controllers/customer/publicTicker.controller.js";

import { errorHandler, notFound } from "./middleware/error.middleware.js";

const app = express();

// The API is deployed behind a single trusted reverse proxy (Vercel).
// Use the original client address for rate-limit buckets instead of the proxy IP.
app.set("trust proxy", 1);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);

      const allowedOrigins = config.allowedOrigins;
      const normalizedOrigin = origin.replace(/\/$/, "");

      const isAllowed = allowedOrigins.includes(normalizedOrigin);

      if (isAllowed) {
        return callback(null, true);
      }

      console.error(`[CORS Error] Blocked origin: "${origin}". Allowed origins:`, allowedOrigins);
      return callback(new Error("Not allowed by CORS"), false);
    },
    credentials: true,
  })
);
app.use(
  helmet({
    crossOriginResourcePolicy: false,
  })
);

app.use(morgan(config.isProduction ? "combined" : "dev", { skip: () => config.isTest }));

// Rate limiter for customer auth endpoints — 10 attempts per 15-minute window
const customerAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => config.isTest,
  message: { success: false, message: "Too many authentication attempts, please try again later" },
});

// Apply rate limiting to critical customer auth entrypoints
app.use("/api/v1/customers/auth/phone-number/send-otp", customerAuthLimiter);
app.use("/api/v1/customers/auth/phone-number/verify", customerAuthLimiter);
app.use("/api/v1/customers/auth/email-otp/send-verification-otp", customerAuthLimiter);
app.use("/api/v1/customers/auth/sign-in/email-otp", customerAuthLimiter);
app.use("/api/v1/customers/auth/email-otp/request-email-change", customerAuthLimiter);
app.use("/api/v1/customers/auth/email-otp/change-email", customerAuthLimiter);

// Mount Better Auth customer auth handler lazily per-request (BEFORE express.json for raw request stream processing)
app.all("/api/v1/customers/auth/*splat", (req, res, next) => {
  return getCustomerAuthHandler()(req, res, next);
});

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Server is healthy",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// TEMP-REMOVE: inspect req.ip / proxy forwarding headers in deployed environment
app.get("/api/debug-ip", (req, res) => {
  res.json({ ip: req.ip, ips: req.ips, xff: req.headers["x-forwarded-for"] });
});

// ---- Admin routes ----
app.use("/api/auth", authRoutes);
app.use("/api/brands", brandRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/products", productRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/images", imageRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/users", userRoutes);
app.use("/api/banners", bannerRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/admin/notifications", notificationRoutes);
app.use("/admin/notifications", notificationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin/notification-templates", notificationTemplateRoutes);
app.use("/admin/notification-templates", notificationTemplateRoutes);
app.use("/api/notification-templates", notificationTemplateRoutes);

// ---- Customer routes ----
app.use("/api/customers/profile", profileRoutes);
app.use("/api/customers/cart", cartRoutes);
app.use("/api/customers/wishlist", wishlistRoutes);
app.use("/api/customers/reviews", reviewRoutes);
app.use("/api/customers/images", customerImageRoutes);
app.use("/api/public", publicRoutes);
app.use("/public/ticker", activeTicker);
app.use("/api/customers/payments", paymentRoutes);
app.use("/api/customer/devices", deviceRoutes);
app.use("/customer/devices", deviceRoutes);
app.use("/api/customers/devices", deviceRoutes);

// Global error handling middleware
app.use(notFound);
app.use(errorHandler);

export default app;
