import { betterAuth } from "better-auth/minimal";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { emailOTP } from "better-auth/plugins/email-otp";
import { toNodeHandler } from "better-auth/node";
import { APIError, createAuthMiddleware } from "better-auth/api";
import mongoose from "mongoose";

import { config } from "./config.js";
import { normalizePhoneNumber } from "../utils/phoneUtils.js";
import { handleMasterOtp } from "./otpHelper.js";
import { ensureCustomerProfileIndex } from "../services/customerIdentity.js";
import { SmsDeliveryError } from "../services/sms/sms.errors.js";
import { createSmsService } from "../services/sms/sms.service.js";
import { enrichCustomerSessionResponse } from "../utils/customerSessionResponse.js";

const phoneOtpPaths = ["/phone-number/send-otp", "/phone-number/verify"];
const emailOtpPaths = [
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
  "/email-otp/verify-email",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
];

let customerAuthInstance = null;
let customerAuthHandler = null;

export async function createCustomerAuth() {
  const db = mongoose.connection.db;
  const client = mongoose.connection.getClient();

  if (!db || !client) {
    throw new Error(
      "Mongoose database connection is not established. Ensure connectDB() has resolved before calling createCustomerAuth()."
    );
  }

  await ensureCustomerProfileIndex();

  try {
    await db
      .collection("customerUser")
      .createIndex({ phoneNumber: 1 }, { unique: true, sparse: true });
  } catch (err) {
    console.error(
      "[CUSTOMER AUTH INDEX ERROR] Failed to create unique sparse index on customerUser.phoneNumber:",
      err
    );
    throw err;
  }

  const verifications = db.collection("customerVerification");
  await verifications.createIndexes([
    {
      key: { identifier: 1 },
      name: "unique_phone_otp_identifier",
      unique: true,
      partialFilterExpression: {
        identifier: { $gte: "phone-number-otp-", $lt: "phone-number-otp." },
      },
    },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
  ]);

  const baseURL = config.betterAuth.url;
  const allowedOrigins = config.betterAuth.trustedOrigins;
  const cookieAttributes = config.betterAuth.cookieAttributes;
  const smsConfig = config.sms;
  const sms = createSmsService(smsConfig);

  customerAuthInstance = betterAuth({
    logger: {
      level: config.isProduction ? "error" : "warn",
      disabled: false,
    },
    basePath: "/api/v1/customers/auth",
    baseURL,
    secret: config.betterAuth.secret,
    disabledPaths: [
      "/sign-in/phone-number",
      "/phone-number/request-password-reset",
      "/phone-number/reset-password",
      "/email-otp/request-password-reset",
      "/forget-password/email-otp",
      "/email-otp/reset-password",
    ],
    rateLimit: {
      enabled: !config.isTest,
      storage: config.isProduction ? "database" : "memory",
    },
    database: mongodbAdapter(db, {
      client,
      transaction: true,
    }),
    user: {
      modelName: "customerUser",
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (user.phoneNumber) {
              user.phoneNumber = normalizePhoneNumber(user.phoneNumber);
              const db = mongoose.connection.db;
              if (db) {
                const existingUser = await db.collection("customerUser").findOne({
                  phoneNumber: user.phoneNumber,
                });
                if (existingUser) {
                  throw new APIError("BAD_REQUEST", {
                    message: "User with this phone number already exists",
                  });
                }
              }
            }
          },
        },
      },
    },
    session: {
      modelName: "customerSession",
      cookieCache: { enabled: false },
    },
    account: {
      modelName: "customerAccount",
    },
    verification: {
      modelName: "customerVerification",
    },
    advanced: {
      useSecureCookies: cookieAttributes.secure,
      ipAddress: { ipAddressHeaders: ["x-storefront-client-ip"] },
      defaultCookieAttributes: cookieAttributes,
    },
    hooks: {
      before: async (ctx) => {
        if (
          config.isProduction &&
          (emailOtpPaths.includes(ctx.path) ||
            (smsConfig.provider !== "msg91" && phoneOtpPaths.includes(ctx.path)))
        ) {
          throw new APIError("SERVICE_UNAVAILABLE", {
            message: "Verification delivery is unavailable",
          });
        }
        if (ctx.body && typeof ctx.body === "object") {
          if (ctx.body.phoneNumber) {
            ctx.body.phoneNumber = normalizePhoneNumber(ctx.body.phoneNumber);
          }
          if (ctx.body.phone) {
            ctx.body.phone = normalizePhoneNumber(ctx.body.phone);
          }
        }
        await handleMasterOtp(ctx);
      },
      after: createAuthMiddleware(async (ctx) => {
        const response = await enrichCustomerSessionResponse(ctx);
        if (!response) {
          return;
        }
        return ctx.json(response);
      }),
    },
    plugins: [
      phoneNumber({
        allowedAttempts: 5,
        sendOTP: async ({ phoneNumber, code }) => {
          try {
            await sms.send({
              to: normalizePhoneNumber(phoneNumber),
              template: "phone-verification",
              variables: { code },
            });
          } catch (error) {
            try {
              // Match the failed code so cleanup leaves a newer challenge in place.
              await verifications.deleteOne({
                identifier: `phone-number-otp-${phoneNumber}`,
                value: new RegExp(`^${code}:\\d+$`),
              });
            } catch {
              console.error("Customer SMS challenge cleanup failed");
            }
            const details = error instanceof SmsDeliveryError ? error : { category: "internal" };
            console.error("Customer SMS delivery failed", {
              provider: smsConfig.provider,
              category: details.category,
              httpStatus: details.httpStatus,
              providerCode: details.providerCode,
            });
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "SMS_UNAVAILABLE",
              message: "Verification delivery is unavailable. Please try again later.",
            });
          }
          if (smsConfig.provider === "msg91") console.info("Customer SMS accepted by MSG91");
        },
        // Indian phone validation: accept supported 10- or 12-digit inputs with optional + prefix
        // (local digits matching ^[6-9]\d{9}$) and normalize to canonical E.164 (+91XXXXXXXXXX).
        phoneNumberValidator: async (phone) => {
          if (!phone || typeof phone !== "string") return false;
          const digits = phone.replace(/\D/g, "");
          let localDigits = "";
          if (digits.length === 10) {
            localDigits = digits;
          } else if (digits.length === 12 && digits.startsWith("91")) {
            localDigits = digits.slice(2);
          } else {
            return false;
          }
          return /^[6-9]\d{9}$/.test(localDigits);
        },
        signUpOnVerification: {
          getTempEmail: (phoneNumber) => {
            const canonical = normalizePhoneNumber(phoneNumber);
            return `${canonical.replace(/[^0-9]/g, "")}@customer.local`;
          },
          getTempName: (phoneNumber) => {
            return normalizePhoneNumber(phoneNumber);
          },
        },
      }),
      emailOTP({
        disableSignUp: true,
        changeEmail: {
          enabled: true,
        },
        // DEVELOPMENT MODE: Logging email OTP code to terminal during dev phase.
        // Later on, this will be replaced with an email provider integration (e.g. Resend / SendGrid).
        sendVerificationOTP: async ({ otp, type }) => {
          if (smsConfig.provider === "mock" && config.logDevelopmentOtp) {
            console.info("[Local email verification code]", type, otp);
          }
        },
      }),
    ],
    trustedOrigins: allowedOrigins,
  });

  customerAuthHandler = toNodeHandler(customerAuthInstance);
  return customerAuthInstance;
}

export function getCustomerAuth() {
  if (!customerAuthInstance) {
    throw new Error(
      "CustomerAuth has not been initialized. Ensure connectDB() and createCustomerAuth() have resolved before making customer auth requests."
    );
  }
  return customerAuthInstance;
}

export function getCustomerAuthHandler() {
  if (!customerAuthHandler) {
    throw new Error(
      "CustomerAuth handler has not been initialized. Ensure connectDB() and createCustomerAuth() have resolved before handling customer auth routes."
    );
  }
  return customerAuthHandler;
}
