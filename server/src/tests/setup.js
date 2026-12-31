import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { normalizePhoneNumber } from "../utils/phoneUtils.js";

Object.assign(process.env, {
  NODE_ENV: "test",
  SHIPPING_MODE: "mock",
  SHIPPING_SYNC_ENABLED: "false",
  CANCELLATION_RECONCILIATION_ENABLED: "false",
  REMITTANCE_SYNC_ENABLED: "false",
  DISABLE_SCHEDULER: "true",
  ITHINK_ACCESS_TOKEN: "",
  ITHINK_SECRET_KEY: "",
  RAZORPAY_WEBHOOK_SECRET: "",
  SHIPPING_MOCK_COD_FEE_PAISE: "3000",
  SHIPPING_MOCK_EXTRA_KG_PAISE: "2500",
  SHIPPING_MOCK_EXPRESS_PREMIUM_PAISE: "5000",
  BETTER_AUTH_SECRET: "test-secret-key-min-32-chars-long!",
  BETTER_AUTH_URL: "http://localhost:5000",
  JWT_SECRET: "test-jwt-secret-min-32-chars-long!",
  FRONTEND_URL: "http://localhost:3000",
  TRUSTED_ORIGINS: "http://localhost:3000",
  IMAGEKIT_PUBLIC_KEY: "test_pub_key",
  IMAGEKIT_PRIVATE_KEY: "test_priv_key",
  IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/test",
  CSV_IMAGE_IMPORT_ORIGINS: "https://cdn.example.com",
  PORT: "5000",
  MONGO_URI: "mongodb://localhost:27017/test",
  FIREBASE_SERVICE_ACCOUNT_B64: "",
  ENABLE_PUSH_STUB: "",
  PUSH_ALLOWLIST_CUSTOMER_IDS: "",
  SMS_PROVIDER: "mock",
  SMS_MOCK_LOG_OTP: "false",
  MSG91_AUTH_KEY: "",
  MSG91_OTP_TEMPLATE_ID: "",
  MSG91_TIMEOUT_MS: "10000",
  LOG_DEVELOPMENT_OTP: "false",
  RAZORPAY_MODE: "test",
  RAZORPAY_KEY_ID: "",
  RAZORPAY_KEY_SECRET: "",
  PAYMENT_TEST_ENABLED: "false",
  PAYMENT_TEST_USER_ID: "",
  PAYMENT_TEST_PRODUCT_ID: "",
});

// Default-deny HTTP in Jest. Tests may explicitly replace this with a stub transport.
if (process.env.JEST_WORKER_ID)
  globalThis.fetch = async () => {
    throw new Error("Automated tests require an explicitly mocked HTTP transport");
  };

let mongoServer;

export const getTestPhoneOtp = async (phoneNumber) => {
  const doc = await mongoose.connection.db.collection("customerVerification").findOne({
    identifier: `phone-number-otp-${normalizePhoneNumber(phoneNumber)}`,
  });
  return doc?.value?.split(":")[0];
};

export const elapseSmsCooldown = async () => {
  await mongoose.connection.db.collection("customerSmsLimits").updateMany({}, [
    {
      $set: {
        requests: {
          $map: { input: "$requests", in: { $subtract: ["$$this", 61_000] } },
        },
      },
    },
  ]);
};

export const connectTestDB = async (databaseName = undefined) => {
  if (process.env.JEST_WORKER_ID) {
    const uri = new URL(process.env.FIBIO_JEST_MONGO_URI);
    if (
      uri.protocol !== "mongodb:" ||
      uri.hostname !== "127.0.0.1" ||
      uri.username ||
      uri.password ||
      !uri.searchParams.has("replicaSet")
    ) {
      throw new Error("Expected a disposable loopback Jest replica set");
    }
    // An independent database for every suite, even when the worker process is reused.
    const dbName = "jest_" + randomUUID().replaceAll("-", "");
    await mongoose.connect(uri.href, { dbName });
    uri.pathname = "/" + dbName;
    return uri.href;
  }
  mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongoServer.getUri(databaseName);
  await mongoose.connect(uri);
  return uri;
};

export const closeTestDB = async () => {
  try {
    await mongoose.disconnect();
  } finally {
    await mongoServer?.stop();
  }
};

export const clearTestDB = async () => {
  if (mongoose.connection.db) {
    const collections = await mongoose.connection.db.collections();
    for (const collection of collections) {
      await collection.deleteMany({});
    }
  }
};
