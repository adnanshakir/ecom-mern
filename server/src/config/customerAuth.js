import { config } from "./config.js";
import { betterAuth } from "better-auth/minimal";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { phoneNumber } from "better-auth/plugins/phone-number";
import { emailOTP } from "better-auth/plugins/email-otp";
import { toNodeHandler } from "better-auth/node";
import { APIError, createAuthMiddleware } from "better-auth/api";
import mongoose from "mongoose";

import { logger } from "./logger.js";
import {
  isCanonicalIndianPhoneNumber,
  normalizePhoneNumber,
  storedIndianPhoneVariants,
} from "../utils/phoneUtils.js";
import { ensureCustomerProfileIndex } from "../services/customerIdentity.js";
import { createPhoneOtpLimiter, phoneOtpPolicy } from "../services/sms/phoneOtpLimits.js";
import { SmsDeliveryError } from "../services/sms/sms.errors.js";
import { createSmsService } from "../services/sms/sms.service.js";
import { enrichCustomerSessionResponse } from "../utils/customerSessionResponse.js";

const phoneSendPath = "/phone-number/send-otp";
const phoneVerifyPath = "/phone-number/verify";
const accountEmailPaths = ["/email-otp/request-email-change", "/email-otp/change-email"];
const smsUnavailable = (retryAfter) =>
  new APIError(
    "SERVICE_UNAVAILABLE",
    {
      code: "SMS_UNAVAILABLE",
      message: "We couldn't send a verification code. Please try again later.",
    },
    { "Retry-After": String(retryAfter) }
  );
const invalidCode = () =>
  new APIError("BAD_REQUEST", {
    code: "INVALID_OTP",
    message: "Invalid or expired verification code",
  });

let customerAuthInstance = null;
let customerAuthHandler = null;

function accountEmailVerification() {
  const plugin = emailOTP({
    disableSignUp: true,
    changeEmail: { enabled: true },
    // Existing local-only email verification uses the stored challenge; no email OTP is ever logged.
    sendVerificationOTP: async () => {},
  });
  // Expose only the two session-bound operations, including in auth.api.
  const { requestEmailChangeEmailOTP, changeEmailEmailOTP } = plugin.endpoints;
  return { ...plugin, endpoints: { requestEmailChangeEmailOTP, changeEmailEmailOTP } };
}

export async function createCustomerAuth({ smsFetch } = {}) {
  const db = mongoose.connection.db;
  const client = mongoose.connection.getClient();

  if (!db || !client) {
    throw new Error(
      "Mongoose database connection is not established. Ensure connectDB() has resolved before calling createCustomerAuth()."
    );
  }

  const baseURL = config.betterAuth.url;
  const allowedOrigins = config.betterAuth.trustedOrigins;
  const cookieAttributes = config.betterAuth.cookieAttributes;
  const smsConfig = config.sms;
  if (config.isTest && smsConfig.provider === "msg91" && !smsFetch) {
    throw new Error("MSG91 tests must supply a stubbed SMS transport");
  }
  const sms = createSmsService(smsConfig, smsFetch);
  const users = db.collection("customerUser");
  const verifications = db.collection("customerVerification");

  await ensureCustomerProfileIndex();
  try {
    const present = (await db.listCollections({ name: "customerUser" }).toArray()).length > 0;
    const indexes = present ? await users.indexes() : [];
    const hasPhoneGuard = indexes.some(
      (index) =>
        index.unique &&
        Object.keys(index.key).length === 1 &&
        index.key.phoneNumber === 1 &&
        (!index.partialFilterExpression ||
          (Object.keys(index.partialFilterExpression).length === 1 &&
            Object.keys(index.partialFilterExpression.phoneNumber || {}).length === 1 &&
            index.partialFilterExpression.phoneNumber?.$gte === ""))
    );
    if (!hasPhoneGuard) await users.createIndex({ phoneNumber: 1 }, { unique: true, sparse: true });
  } catch {
    throw new Error(
      "Customer phone uniqueness index could not be verified. Run the customer identity audit."
    );
  }

  await verifications
    .createIndexes([
      {
        key: { identifier: 1 },
        name: "unique_phone_otp_identifier",
        unique: true,
        partialFilterExpression: {
          identifier: { $gte: "phone-number-otp-", $lt: "phone-number-otp." },
        },
      },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    ])
    .catch(() => {
      throw new Error("Customer verification indexes could not be verified");
    });

  // Better Auth's database limiter needs a unique key for atomic first use across API instances.
  await db.collection("rateLimit").createIndex({ key: 1 }, { unique: true });
  const phoneOtpLimits = await createPhoneOtpLimiter(db, config.betterAuth.secret);

  const auth = betterAuth({
    logger: {
      level: "warn",
      log: (level) => logger.warn("auth.library_warning", { severity: level }),
    },
    databaseHooks: {
      session: {
        create: { after: async () => logger.debug("auth.session_created") },
        delete: { after: async () => logger.debug("auth.session_invalidated") },
      },
    },
    basePath: "/api/v1/customers/auth",
    baseURL,
    secret: config.betterAuth.secret,
    disabledPaths: [
      "/sign-up/email",
      "/sign-in/email",
      "/send-verification-email",
      "/verify-email",
      "/change-email",
      "/sign-in/phone-number",
      "/phone-number/request-password-reset",
      "/phone-number/reset-password",
    ],
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        [phoneSendPath]: {
          window: config.behaviour.authWindowSeconds,
          max: config.behaviour.authSendMax,
        },
        [phoneVerifyPath]: {
          window: config.behaviour.authWindowSeconds,
          max: config.behaviour.authVerifyMax,
        },
      },
    },
    database: mongodbAdapter(db, {
      client,
      transaction: true,
    }),
    user: {
      modelName: "customerUser",
    },
    session: {
      modelName: "customerSession",
      expiresIn: config.behaviour.sessionExpiresSeconds,
      updateAge: config.behaviour.sessionUpdateSeconds,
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
        if (accountEmailPaths.includes(ctx.path)) {
          if (config.isProduction) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              message: "Account email verification is temporarily unavailable",
            });
          }
          if (/@customer\.local$/i.test(ctx.body?.newEmail)) {
            throw new APIError("BAD_REQUEST", { message: "Enter a valid email address" });
          }
        }
        if (ctx.path !== phoneSendPath && ctx.path !== phoneVerifyPath) return;
        logger.debug(
          ctx.path === phoneSendPath ? "auth.code_request_received" : "auth.verification_received"
        );
        const phone = normalizePhoneNumber(ctx.body?.phoneNumber);
        if (!isCanonicalIndianPhoneNumber(phone)) {
          logger.warn("auth.validation_failed", { reason: "invalid_mobile" });
          throw new APIError("BAD_REQUEST", {
            code: "INVALID_PHONE_NUMBER",
            message: "Enter a valid Indian mobile number",
          });
        }

        const sending = ctx.path === phoneSendPath;
        const reservation = await phoneOtpLimits.reserve(sending ? "send" : "verify", phone);
        const { retryAfter } = reservation;
        if (retryAfter) {
          logger.warn("auth.rate_limited", { action: sending ? "send" : "verify", retryAfter });
          throw new APIError(
            "TOO_MANY_REQUESTS",
            { code: "TOO_MANY_REQUESTS", message: "Too many requests. Please try again later." },
            { "Retry-After": String(retryAfter) }
          );
        }

        if (sending) {
          ctx.context.smsReservation = reservation;
          ctx.body.phoneNumber = phone;
          return;
        }

        // Better Auth looks up the verification and user by the same phone field.
        // Use the original database value for an existing compact legacy account.
        const matches = await users
          .find(
            { phoneNumber: { $in: storedIndianPhoneVariants(phone) } },
            { projection: { phoneNumber: 1 } }
          )
          .limit(2)
          .toArray();
        if (!sending && matches.length > 1) throw invalidCode();
        ctx.body.phoneNumber = matches.length === 1 ? matches[0].phoneNumber : phone;
      },
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === phoneVerifyPath) {
          const errorCode = ctx.context.returned?.body?.code;
          if (
            ["OTP_EXPIRED", "OTP_NOT_FOUND", "INVALID_OTP", "PHONE_NUMBER_EXIST"].includes(
              errorCode
            )
          ) {
            logger.warn("auth.verification_failed", { reason: "invalid_or_expired" });
            throw invalidCode();
          }
        }
        if (ctx.path === phoneVerifyPath) {
          const failed = Boolean(ctx.context.returned?.body?.code);
          logger[failed ? "warn" : "debug"](
            failed ? "auth.verification_failed" : "auth.verification_succeeded"
          );
        }
        const response = await enrichCustomerSessionResponse(ctx);
        if (!response) {
          return;
        }
        return ctx.json(response);
      }),
    },
    plugins: [
      phoneNumber({
        otpLength: 6,
        ...phoneOtpPolicy,
        sendOTP: async ({ phoneNumber, code }, ctx) => {
          const to = normalizePhoneNumber(phoneNumber);
          const { requestId, delay } = ctx.context.smsReservation;
          const wait = () => phoneOtpLimits.getSendDelay(to).catch(() => delay);
          const verification = {
            identifier: `phone-number-otp-${phoneNumber}`,
            value: `${code}:0`,
          };
          let issuedVerification;
          let delivery;
          try {
            issuedVerification = await verifications.findOne(verification, {
              projection: { _id: 1 },
            });
            logger.debug("sms.provider_request_initiated", { provider: smsConfig.provider });
            delivery = await sms.send({
              to,
              template: "phone-verification",
              variables: { code },
            });
            if (!(await phoneOtpLimits.markAccepted(to, requestId, code))) {
              throw new SmsDeliveryError("superseded");
            }
          } catch (error) {
            const details = error instanceof SmsDeliveryError ? error : { category: "internal" };
            // Clean up only the library's original record. Acceptance lives in the limiter.
            if (issuedVerification && details.category !== "superseded") {
              try {
                await verifications.deleteOne({ _id: issuedVerification._id, ...verification });
              } catch {
                logger.error("sms.challenge_cleanup_failed");
              }
            }
            logger.error("sms.provider_rejected", {
              provider: smsConfig.provider,
              category: details.category,
              httpStatus: details.httpStatus,
              providerCode: details.providerCode,
            });
            throw smsUnavailable(await wait());
          }
          if (
            delivery.requestId &&
            ![to.slice(1), code, smsConfig.authKey]
              .filter(Boolean)
              .some((secret) => delivery.requestId.includes(secret))
          ) {
            logger.debug("sms.provider_accepted", {
              provider: smsConfig.provider,
              providerRequestId: delivery.requestId,
              httpStatus: delivery.httpStatus,
            });
          }
          ctx.setHeader("X-OTP-Resend-After", String(await wait()));
        },
        verifyOTP: async ({ phoneNumber, code }) => {
          const phone = normalizePhoneNumber(phoneNumber);
          if (!isCanonicalIndianPhoneNumber(phone) || !/^\d{6}$/.test(code)) return false;
          const { exhausted, valid } = await phoneOtpLimits.consume(phone, code);
          if (exhausted) {
            logger.warn("auth.verification_failed", { reason: "attempts_exhausted" });
            throw new APIError("FORBIDDEN", {
              code: "TOO_MANY_ATTEMPTS",
              message: "Too many attempts. Request a new verification code.",
            });
          }
          logger[valid ? "debug" : "warn"](
            valid ? "auth.code_consumed" : "auth.verification_failed",
            { reason: exhausted ? "attempts_exhausted" : valid ? "accepted" : "invalid_or_expired" }
          );
          return valid;
        },
        phoneNumberValidator: (phone) => isCanonicalIndianPhoneNumber(normalizePhoneNumber(phone)),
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
      accountEmailVerification(),
    ],
    trustedOrigins: allowedOrigins,
  });

  customerAuthHandler = toNodeHandler(async (request) => {
    const response = await auth.handler(request);
    const ipRetryAfter = response.headers.get("X-Retry-After");
    // Better Auth's native IP limiter emits X-Retry-After. Expose the standard header too.
    if (response.status === 429 && ipRetryAfter && !response.headers.has("Retry-After")) {
      response.headers.set("Retry-After", ipRetryAfter);
      logger.warn("auth.ip_rate_limited", { retryAfter: Number(ipRetryAfter) });
    }
    return response;
  });
  customerAuthInstance = auth;
  return auth;
}

export async function consumeCustomerPhoneOtp(phoneNumber, code) {
  const auth = getCustomerAuth();
  return auth.api.consumePhoneNumberOTP({ body: { phoneNumber, code } });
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
