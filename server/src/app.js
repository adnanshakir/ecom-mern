import shippingRoutes from "./routes/shipping.routes.js";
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
import accountRoutes from "./routes/customer/account.routes.js";
import { handleRazorpayWebhook } from "./controllers/customer/payment.controller.js";
import ApiError from "./utils/apiError.js";
import deviceRoutes from "./routes/customer/device.routes.js";
import { activeTicker } from "./controllers/customer/publicTicker.controller.js";

import { errorHandler, notFound } from "./middleware/error.middleware.js";

const app = express();

app.set("trust proxy", config.trustedProxyHops || false);
app.disable("x-powered-by");

// Razorpay signs the original JSON bytes. Register this before the body parser.
app.post(
  "/api/webhooks/razorpay",
  express.raw({ type: "application/json", limit: "256kb" }),
  handleRazorpayWebhook
);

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

      return callback(new ApiError(403, "Origin is not allowed"));
    },
    credentials: true,
  })
);
app.use(
  helmet({
    crossOriginResourcePolicy: false,
  })
);

// Keep query strings, referrers and cookies out of access logs.
morgan.token("request-path", (req) => req.path);
app.use(morgan(":method :request-path :status :response-time ms", { skip: () => config.isTest }));

// Browser requests using cookies must pass an origin check before any state change.
app.use("/api", (req, res, next) => {
  const safeMethod = ["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (!safeMethod && req.get("Sec-Fetch-Site") === "cross-site" && !req.get("Origin")) {
    return next(new ApiError(403, "Request origin is required"));
  }
  next();
});

app.use(
  ["/api/auth", "/api/v1/customers/auth", "/api/customers", "/api/customer"],
  (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  }
);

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
  // Overwrite any incoming value with the IP resolved by Express's proxy policy.
  req.headers["x-storefront-client-ip"] = req.ip;
  return getCustomerAuthHandler()(req, res, next);
});

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use(cookieParser());

app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Server is healthy",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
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
app.use("/api/shipping", shippingRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/admin/notifications", notificationRoutes);
app.use("/admin/notifications", notificationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin/notification-templates", notificationTemplateRoutes);
app.use("/admin/notification-templates", notificationTemplateRoutes);
app.use("/api/notification-templates", notificationTemplateRoutes);

// ---- Customer routes ----
app.use("/api/customers/profile", profileRoutes);
app.use("/api/customers", accountRoutes);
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
