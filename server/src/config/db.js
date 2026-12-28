import mongoose from "mongoose";
import { logger } from "./logger.js";
import { config } from "./config.js";
import { ensureRefreshTokenIndexes } from "../models/admin/refreshToken.model.js";

const LEGACY_ORDER_INDEXES = ["razorpayOrderId_1", "razorpayPaymentId_1", "status_1"];

/**
 * Ensure production deployments run against a MongoDB replica set (or mongos)
 * so multi-document refresh-token rotation transactions are supported.
 */
export const ensureProductionReplicaSet = async () => {
  if (!config.isProduction) return;
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("Database connection unavailable for replica set check.");
  }
  const hello = await db.admin().command({ hello: 1 });
  if (!hello?.setName && hello?.msg !== "isdbgrid") {
    throw new Error(
      "Production MongoDB must run as a replica set (or sharded cluster) to support refresh token transactions."
    );
  }
};

/**
 * Drop stale top-level Order indexes left behind by an earlier schema version
 * where payment fields were stored at the root of Order documents.
 */
export const cleanupLegacyOrderIndexes = async () => {
  const db = mongoose.connection.db;
  if (!db) return;

  const collections = await db.listCollections({ name: "orders" }).toArray();
  if (!collections.length) return;

  const ordersCollection = db.collection("orders");
  const indexes = await ordersCollection.indexes();
  for (const indexName of LEGACY_ORDER_INDEXES) {
    if (indexes.some((idx) => idx.name === indexName)) {
      try {
        await ordersCollection.dropIndex(indexName);
      } catch (error) {
        if (error?.code === 27 || error?.codeName === "IndexNotFound") {
          continue;
        }
        throw error;
      }
    }
  }
};

export const connectDB = async () => {
  try {
    await mongoose.connect(config.mongodbUri);
    await ensureProductionReplicaSet();
    await cleanupLegacyOrderIndexes();
    await ensureRefreshTokenIndexes();

    logger.info("database.connected");
  } catch (error) {
    logger.error("database.connection_failed", { type: error.name, code: error.code });

    process.exit(1);
  }
};
