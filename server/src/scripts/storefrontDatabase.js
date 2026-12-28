// CLI only. No imports from this module are allowed in the HTTP application.
import { readdir, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import mongoose from "mongoose";
import { runtimeEnv } from "../config/env.js";
import {
  effectiveCollectionOptions,
  fenceField,
  withWriteFence,
  recoverWriteFence,
} from "./storefrontWriteFence.js";
import { auditCustomerIdentity } from "./auditCustomerIdentity.js";
import { restoreStorefrontBackup } from "./restoreStorefrontBackup.js";

const { EJSON } = mongoose.mongo.BSON;
const digest = (value) =>
  createHash("sha256")
    .update(EJSON.stringify(value, { relaxed: false }))
    .digest("hex");
const reference = (id) => digest(String(id)).slice(0, 16);
const authNames = [
  "customerUser",
  "customerSession",
  "customerAccount",
  "customerVerification",
  "customerSmsLimits",
];

async function modelCollections() {
  const root = fileURLToPath(new URL("../models/", import.meta.url));
  async function load(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await load(path.join(dir, entry.name));
      else if (entry.name.endsWith(".model.js"))
        await import(pathToFileURL(path.join(dir, entry.name)).href);
    }
  }
  await load(root);
  return Object.fromEntries(
    Object.entries(mongoose.models).map(([name, model]) => [name, model.collection.collectionName])
  );
}

export async function snapshotDatabase(db, session) {
  const metadata = await db.listCollections().toArray();
  if (metadata.some(({ type }) => type !== "collection"))
    throw new Error("Views or special collections require separate review");
  const names = metadata.map(({ name }) => name).sort();
  const collections = {};
  for (const name of names) {
    if (name.startsWith("system.")) throw new Error("System collection requires separate review");
    const collection = db.collection(name);
    const documents = await collection
      .find({}, { session })
      .sort({ _id: 1 })
      .limit(100001)
      .toArray();
    if (documents.length > 100000)
      throw new Error("Large database requires a streaming mongodump workflow before reset");
    collections[name] = {
      options: effectiveCollectionOptions(metadata.find((entry) => entry.name === name).options),
      documents,
      indexes: await collection.indexes(),
    };
  }
  return { database: db.databaseName, collections };
}

export async function planStorefrontReset(snapshot, { includeDummyTransactions = false } = {}) {
  const models = await modelCollections();
  const docs = (name) => snapshot.collections[name]?.documents ?? [];
  const blockers = [];
  const filters = {};
  const mutations = {};
  const known = new Set([...Object.values(models), ...authNames, "rateLimit"]);
  const customerUsers = docs("customerUser");
  // Customer auth has a dedicated adapter. Unexpected admin fields make ownership ambiguous.
  const adminLike = (row) =>
    row.role != null || row.roles != null || row.isAdmin === true || row.permissions != null;
  if (customerUsers.some(adminLike))
    blockers.push("Administrative or ambiguous fields in customerUser");
  const userIds = new Set(
    customerUsers.flatMap((row) => [String(row._id), ...(row.id ? [String(row.id)] : [])])
  );
  const profiles = docs(models.CustomerProfile);
  const profileIds = new Set(profiles.map((row) => String(row._id)));
  const select = (name, predicate, description) => {
    const all = docs(name);
    const selected = all.filter(
      includeDummyTransactions &&
        [
          models.CustomerProfile,
          "customerSession",
          "customerAccount",
          models.Cart,
          models.Wishlist,
          models.Review,
          models.DeviceToken,
          models.NotificationLog,
          models.ReviewImage,
        ].includes(name)
        ? (row) => !adminLike(row)
        : predicate
    );
    if (selected.length !== all.length) blockers.push(`Unowned or ambiguous records in ${name}`);
    filters[name] = {
      ids: selected.map((row) => row._id),
      ownership: includeDummyTransactions
        ? `${description}; dedicated customer namespace includes approved orphaned records`
        : description,
    };
  };
  select(
    "customerUser",
    (row) => !adminLike(row),
    "Dedicated customer adapter; administrative fields excluded"
  );
  select(
    models.CustomerProfile,
    (row) => userIds.has(String(row.authUserId)),
    "authUserId belongs to customerUser; addresses are embedded"
  );
  for (const name of ["customerSession", "customerAccount"])
    select(name, (row) => userIds.has(String(row.userId)), "userId belongs to customerUser");
  for (const name of ["customerVerification", "customerSmsLimits"])
    select(
      name,
      () => true,
      "Dedicated storefront-only auth namespace configured in customerAuth.js / phoneOtpLimits.js"
    );
  for (const model of ["Cart", "Wishlist", "Review", "DeviceToken", "NotificationLog"])
    select(
      models[model],
      (row) => profileIds.has(String(row.customer)),
      "customer belongs to a verified storefront profile"
    );
  select(
    models.ReviewImage,
    (row) => userIds.has(String(row.owner)),
    "owner belongs to customerUser; remote image files are preserved"
  );

  for (const name of [
    models.Order,
    models.Shipment,
    models.Ndr,
    models.Remittance,
    models.RemittanceDay,
    models.RemittanceAudit,
  ]) {
    if (includeDummyTransactions)
      select(
        name,
        () => true,
        "Explicitly approved dummy financial/fulfillment namespace, including orphaned records"
      );
    else if (docs(name).length)
      blockers.push(
        `Financial/fulfillment review required: ${name} (${docs(name).length}); no automatic deletion`
      );
  }
  if (
    !includeDummyTransactions &&
    docs(models.InventoryMovement).some(
      (row) => row.order || (["sale", "return"].includes(row.type) && !row.historicalOrderId)
    )
  )
    blockers.push("Inventory movements contain order-related activity");
  if (includeDummyTransactions) {
    const customerPaths = new Set([
      "/get-session",
      "/sign-out",
      "/list-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
      "/phone-number/send-otp",
      "/phone-number/verify",
      "/email-otp/request-email-change",
      "/email-otp/change-email",
    ]);
    const rateRows = docs("rateLimit").filter(
      (row) => typeof row.key === "string" && customerPaths.has(row.key.slice(row.key.indexOf("/")))
    );
    filters.rateLimit = {
      ids: rateRows.map((row) => row._id),
      ownership:
        "Only identified customer Better Auth endpoint keys; other shared rate-limit rows are preserved",
    };
    for (const name of ["customers", "customerrefreshtokens"]) {
      known.add(name);
      select(
        name,
        (row) => !adminLike(row),
        "Previously audited legacy dedicated storefront namespace"
      );
    }
    mutations[models.InventoryMovement] = docs(models.InventoryMovement)
      .filter((row) => row.order != null)
      .map((row) => {
        if (row.historicalOrderId && row.historicalOrderId !== String(row.order))
          blockers.push("Conflicting inventory historical order identity");
        return { id: row._id, unset: ["order"], set: { historicalOrderId: String(row.order) } };
      });
  }
  for (const name of Object.keys(snapshot.collections)) {
    if (!known.has(name) && docs(name).length)
      blockers.push(`Unknown collection requires ownership review: ${name}`);
  }
  // Shared collections are preserved whole. A customer-specific admin-managed campaign must be reviewed.
  if (docs(models.Notification).some((row) => row.customer || row.customerId || row.userId))
    blockers.push("Shared notifications contain customer references");
  const deletion = Object.entries(filters).map(([collection, entry]) => ({
    collection,
    before: docs(collection).length,
    count: entry.ids.length,
    ownership: entry.ownership,
    records: entry.ids.map(reference),
  }));
  const preserved = Object.keys(snapshot.collections).map((collection) => ({
    collection,
    before: docs(collection).length,
    after: docs(collection).length - (filters[collection]?.ids.length ?? 0),
    indexes: snapshot.collections[collection].indexes.length,
  }));
  const orderRows = docs(models.Order);
  const financialReview = {
    orders: orderRows.length,
    explicitTestPayments: orderRows.filter((row) => row.payment?.gatewayMode === "test").length,
    explicitLivePayments: orderRows.filter((row) => row.payment?.gatewayMode === "live").length,
    unknownPaymentMode: orderRows.filter(
      (row) => !["test", "live"].includes(row.payment?.gatewayMode)
    ).length,
    paid: orderRows.filter((row) => row.payment?.status === "paid").length,
    cod: orderRows.filter((row) => row.payment?.method === "cod").length,
    deductedStock: orderRows.filter((row) => row.stockDeducted && !row.stockRestored).length,
    refunds: orderRows.filter(
      (row) => row.payment?.refundId || ["refund_pending", "refunded"].includes(row.payment?.status)
    ).length,
    shipments: docs(models.Shipment).length,
    note: "Test-looking records still require explicit review because inventory and fulfillment references may be active",
  };
  const indexAudit = Object.fromEntries(
    Object.entries(snapshot.collections).map(([name, entry]) => [
      name,
      entry.indexes.map(
        ({ name, key, unique, sparse, expireAfterSeconds, partialFilterExpression }) => ({
          name,
          key,
          unique: name === "_id_" || Boolean(unique),
          sparse: Boolean(sparse),
          ...(expireAfterSeconds !== undefined && { expireAfterSeconds }),
          ...(partialFilterExpression && { partialFilterExpression }),
        })
      ),
    ])
  );
  return {
    database: snapshot.database,
    includeDummyTransactions,
    mutations,
    blockers,
    deletion,
    preserved,
    financialReview,
    indexAudit,
    filters,
    fingerprint: digest(snapshot),
  };
}

export async function createVerifiedBackup(snapshot, directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, `storefront-${Date.now()}.ejson.gz`);
  const bytes = gzipSync(EJSON.stringify(snapshot, { relaxed: false }));
  await writeFile(filename, bytes, { flag: "wx", mode: 0o600 });
  const restored = EJSON.parse(gunzipSync(await readFile(filename)).toString(), { relaxed: false });
  if (digest(restored) !== digest(snapshot)) throw new Error("Backup verification failed");
  await writeFile(`${filename}.sha256`, createHash("sha256").update(bytes).digest("hex"), {
    flag: "wx",
    mode: 0o600,
  });
  return { filename, verified: true, fingerprint: digest(snapshot) };
}

export async function verifyBackupRestoration(backup, snapshot) {
  // A real restore drill happens locally, never in another production/Atlas database.
  const { MongoMemoryServer } = await import("mongodb-memory-server");
  const server = await MongoMemoryServer.create({
    instance: { args: ["--setParameter", "ttlMonitorEnabled=false"] },
  });
  const client = new mongoose.mongo.MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db("fibio_backup_verification");
    await restoreStorefrontBackup(db, backup.filename, db.databaseName);
    const restored = await snapshotDatabase(db);
    if (digest(restored.collections) !== digest(snapshot.collections))
      throw new Error("Backup restore drill mismatch");
    backup.restorationVerified = true;
  } finally {
    await client.close();
    await server.stop();
  }
  return backup;
}

export function verifyResetSnapshot(before, after, plan) {
  const expected = { ...before, collections: {} };
  for (const [name, entry] of Object.entries(before.collections)) {
    const removed = new Set((plan.filters[name]?.ids || []).map(String));
    expected.collections[name] = {
      ...entry,
      documents: entry.documents
        .filter((row) => !removed.has(String(row._id)))
        .map((row) => {
          const change = (plan.mutations?.[name] || []).find(
            (item) => String(item.id) === String(row._id)
          );
          if (!change) return row;
          const result = { ...row, ...change.set };
          for (const field of change.unset) delete result[field];
          return result;
        }),
    };
  }
  if (digest(expected) !== digest(after))
    throw new Error(
      "Post-reset preservation or collection-policy verification failed; retain backup"
    );
  return true;
}

export async function executeStorefrontReset(
  db,
  client,
  plan,
  backup,
  confirmation,
  maintenanceConfirmed = false,
  { writeFence, onLocked } = {}
) {
  if (confirmation !== db.databaseName || !maintenanceConfirmed)
    throw new Error(
      "Exact target database confirmation and explicit maintenance acknowledgement are required"
    );
  if (plan.blockers.length) throw new Error("Audit blockers must be resolved before deletion");
  if (!backup?.verified || backup.fingerprint !== plan.fingerprint)
    throw new Error("A verified matching backup is required");
  const bytes = await readFile(backup.filename);
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    (await readFile(`${backup.filename}.sha256`, "utf8")).trim()
  )
    throw new Error("Backup checksum mismatch");
  if (digest(EJSON.parse(gunzipSync(bytes).toString(), { relaxed: false })) !== plan.fingerprint)
    throw new Error("Backup content mismatch");
  if (plan.includeDummyTransactions && (!writeFence || !backup.restorationVerified))
    throw new Error(
      "Dummy transactional reset requires an active database write fence and a successful restore drill"
    );
  if (writeFence) {
    if (
      !writeFence.id ||
      !writeFence.validator ||
      writeFence.snapshot?.database !== db.databaseName
    )
      throw new Error("Invalid database write fence context");
    const entries = await db.listCollections().toArray();
    if (
      entries.some(
        ({ options }) => JSON.stringify(options?.validator) !== JSON.stringify(writeFence.validator)
      )
    )
      throw new Error("Database write fence is not active on every collection");
  }
  const normalized = (snapshot) => {
    if (writeFence)
      for (const [name, entry] of Object.entries(snapshot.collections))
        entry.options = writeFence.snapshot.collections[name]?.options || entry.options;
    return snapshot;
  };
  const session = client.startSession();
  try {
    await session.withTransaction(
      async () => {
        const before = normalized(await snapshotDatabase(db, session));
        if (digest(before) !== plan.fingerprint)
          throw new Error("Database changed since audit; run a new dry-run");
        if (writeFence) {
          // A real write acquires document locks for every existing record, including preserved content.
          // Strict temporary validators reject new ordinary inserts/updates. Concurrent deletes wait
          // for these locks, and any write that wins the race before locking invalidates the snapshot.
          for (const [name, entry] of Object.entries(before.collections)) {
            if (entry.documents.length)
              await db
                .collection(name)
                .updateMany(
                  { _id: { $in: entry.documents.map((row) => row._id) } },
                  { $set: { [fenceField]: writeFence.id } },
                  { session, bypassDocumentValidation: true }
                );
          }
          if (onLocked) await onLocked();
        }
        for (const [name, { ids }] of Object.entries(plan.filters)) {
          if (!ids.length) continue;
          const result = await db.collection(name).deleteMany({ _id: { $in: ids } }, { session });
          if (result.deletedCount !== ids.length)
            throw new Error("Deletion count changed; transaction aborted");
        }
        for (const [name, changes] of Object.entries(plan.mutations || {}))
          for (const change of changes) {
            await db.collection(name).updateOne(
              { _id: change.id },
              {
                $unset: Object.fromEntries(change.unset.map((field) => [field, ""])),
                $set: change.set,
              },
              { session, bypassDocumentValidation: true }
            );
          }
        if (writeFence)
          for (const name of Object.keys(before.collections))
            await db
              .collection(name)
              .updateMany(
                { [fenceField]: writeFence.id },
                { $unset: { [fenceField]: "" } },
                { session, bypassDocumentValidation: true }
              );
        const after = normalized(await snapshotDatabase(db, session));
        verifyResetSnapshot(before, after, plan);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
    );
  } finally {
    await session.endSession();
  }
  const after = await planStorefrontReset(normalized(await snapshotDatabase(db)), {
    includeDummyTransactions: plan.includeDummyTransactions,
  });
  if (after.blockers.length || after.deletion.some((row) => row.count))
    throw new Error("Post-reset verification needs operator review; retain backup");
  return { verified: true, deleted: plan.deletion.reduce((sum, row) => sum + row.count, 0) };
}

async function main() {
  const args = process.argv.slice(2);
  if (
    args.some(
      (arg) =>
        ![
          "--audit",
          "--dry-run",
          "--execute",
          "--maintenance-confirmed",
          "--include-dummy-transactions",
        ].includes(arg) &&
        !arg.startsWith("--confirm-database=") &&
        !arg.startsWith("--restore-write-fence=")
    )
  )
    throw new Error("Unknown cleanup option");
  if (args.includes("--execute") && (args.includes("--audit") || args.includes("--dry-run")))
    throw new Error("Conflicting cleanup options");
  const uri = runtimeEnv.MONGO_URI;
  if (!uri) throw new Error("Missing MONGO_URI");
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db();
    const confirmation = args
      .find((arg) => arg.startsWith("--confirm-database="))
      ?.split("=")
      .slice(1)
      .join("=");
    const recovery = args.find((arg) => arg.startsWith("--restore-write-fence="));
    if (recovery) {
      console.log(
        JSON.stringify(
          await recoverWriteFence(db, recovery.slice("--restore-write-fence=".length), confirmation)
        )
      );
      return;
    }
    const snapshot = await snapshotDatabase(db);
    const plan = await planStorefrontReset(snapshot, {
      includeDummyTransactions: args.includes("--include-dummy-transactions"),
    });
    const { filters: _filters, mutations: _mutations, ...preview } = plan;
    console.log(
      JSON.stringify(
        {
          mode: args.includes("--execute") ? "execute" : "dry-run",
          host: client.options.hosts.map(({ host }) => host).join(", "),
          backup: "Not created during audit/dry-run; required and verified before execution",
          ...preview,
          identity: await auditCustomerIdentity(db),
        },
        null,
        2
      )
    );
    if (!args.includes("--execute")) return;
    if (confirmation !== db.databaseName || !args.includes("--maintenance-confirmed"))
      throw new Error(
        "Use --confirm-database=<exact name> --maintenance-confirmed for the reviewed write-fenced maintenance operation"
      );
    if (plan.blockers.length) throw new Error("Resolve audit blockers first");
    const directory = fileURLToPath(new URL("../../../.private-backups/", import.meta.url));
    const backup = await createVerifiedBackup(snapshot, directory);
    if (plan.includeDummyTransactions) await verifyBackupRestoration(backup, snapshot);
    console.log(
      JSON.stringify({
        backup: backup.filename,
        verified: backup.verified,
        restorationVerified: Boolean(backup.restorationVerified),
      })
    );
    const result = await withWriteFence(
      db,
      snapshot,
      `${backup.filename}.write-fence.json`,
      (writeFence) =>
        executeStorefrontReset(db, client, plan, backup, confirmation, true, { writeFence })
    );
    const finalSnapshot = await snapshotDatabase(db);
    verifyResetSnapshot(snapshot, finalSnapshot, plan);
    const report = {
      ...result,
      database: db.databaseName,
      backupVerified: true,
      restorationVerified: Boolean(backup.restorationVerified),
      writeFenceRestored: true,
      inventoryReferencesArchived: Object.values(plan.mutations).reduce(
        (sum, rows) => sum + rows.length,
        0
      ),
      collections: Object.entries(snapshot.collections).map(([collection, entry]) => ({
        collection,
        before: entry.documents.length,
        after: finalSnapshot.collections[collection].documents.length,
        indexesBefore: entry.indexes.length,
        indexesAfter: finalSnapshot.collections[collection].indexes.length,
      })),
    };
    await writeFile(`${backup.filename}.result.json`, JSON.stringify(report, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(
      JSON.stringify({
        event: "storefront_database.failed",
        type: error.name,
        code: error.code,
        message: /Mongo|network|server selection/i.test(error.name)
          ? "Database access unavailable"
          : error.message,
      })
    );
    process.exitCode = 1;
  });
}
