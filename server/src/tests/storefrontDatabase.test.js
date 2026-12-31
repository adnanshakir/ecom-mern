import { beforeAll, afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { connectTestDB, clearTestDB, closeTestDB } from "./setup.js";
import {
  snapshotDatabase,
  planStorefrontReset,
  createVerifiedBackup,
  executeStorefrontReset,
  verifyBackupRestoration,
} from "../scripts/storefrontDatabase.js";
import { restoreStorefrontBackup } from "../scripts/restoreStorefrontBackup.js";
import { withWriteFence, fenceField } from "../scripts/storefrontWriteFence.js";

let directory, db, client;
beforeAll(async () => {
  await connectTestDB();
  db = mongoose.connection.db;
  client = mongoose.connection.getClient();
  await planStorefrontReset({ database: db.databaseName, collections: {} });
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  directory = await mkdtemp(path.join(tmpdir(), "fibio-reset-test-"));
});
beforeEach(clearTestDB);
afterAll(async () => {
  await closeTestDB();
  await rm(directory, { recursive: true, force: true });
});

async function fixtures() {
  const userId = new mongoose.Types.ObjectId(),
    profileId = new mongoose.Types.ObjectId();
  await db.collection("customerUser").insertOne({ _id: userId, phoneNumber: "+919876500005" });
  await db
    .collection("customerprofiles")
    .insertOne({ _id: profileId, authUserId: String(userId), addresses: [{ city: "fixture" }] });
  await db
    .collection("customerSession")
    .insertOne({ userId: String(userId), token: "fixture-session" });
  await db.collection("carts").insertOne({ customer: profileId, items: [] });
  await db.collection("wishlists").insertOne({ customer: profileId });
  await db.collection("users").insertOne({ email: "admin@example.com", role: "superadmin" });
  await db
    .collection("refreshtokens")
    .insertOne({ user: new mongoose.Types.ObjectId(), token: "admin-fixture" });
  await db.collection("products").insertOne({ name: "catalog fixture" });
  await db.collection("categories").insertOne({ name: "category fixture" });
  await db.collection("productvariants").insertOne({ sku: "fixture-sku", stock: 42 });
  await db.collection("rateLimit").insertOne({ key: "shared-fixture", count: 1 });
}

describe("storefront cleanup safeguards", () => {
  it("dry-runs exact ownership filters while preserving shared and admin collections", async () => {
    await fixtures();
    const before = await snapshotDatabase(db);
    const plan = await planStorefrontReset(before);
    expect(plan.blockers).toEqual([]);
    expect(plan.deletion.find(({ collection }) => collection === "carts").count).toBe(1);
    for (const name of [
      "users",
      "refreshtokens",
      "products",
      "categories",
      "productvariants",
      "rateLimit",
    ])
      expect(plan.filters[name]).toBeUndefined();
    expect(await snapshotDatabase(db)).toEqual(before);
    expect(JSON.stringify(plan.deletion)).not.toContain("fixture-session");
  });
  it("preserves historical sale/return movements without inventing dangling order references", async () => {
    await fixtures();
    await db
      .collection("inventorymovements")
      .insertOne({ type: "sale", quantityChange: -1, previousStock: 43, newStock: 42 });
    const before = await snapshotDatabase(db);
    const plan = await planStorefrontReset(before);
    expect(plan.blockers).toEqual([]);
    expect(plan.filters.inventorymovements).toBeUndefined();
    expect(await snapshotDatabase(db)).toEqual(before);
  });
  it("blocks financial activity, shared ownership and orphaned references", async () => {
    await fixtures();
    await db
      .collection("orders")
      .insertOne({ customer: new mongoose.Types.ObjectId(), payment: { status: "paid" } });
    await db.collection("customerSession").insertOne({ userId: "missing" });
    await db.collection("customerUser").insertOne({ role: "admin" });
    await db.collection("unclassified").insertOne({ customer: "ambiguous" });
    try {
      const plan = await planStorefrontReset(await snapshotDatabase(db));
      expect(plan.blockers.join(" ")).toMatch(/Financial/);
      expect(plan.blockers.join(" ")).toMatch(/customerSession/);
      expect(plan.blockers.join(" ")).toMatch(/Administrative/);
      expect(plan.blockers.join(" ")).toMatch(/Unknown/);
      await expect(
        executeStorefrontReset(db, client, plan, { verified: true }, db.databaseName, true)
      ).rejects.toThrow(/blockers/);
    } finally {
      await db.collection("unclassified").deleteMany({});
    }
  });
  it("requires target confirmation, stopped writers and a verified matching backup", async () => {
    await fixtures();
    const plan = await planStorefrontReset(await snapshotDatabase(db));
    await expect(executeStorefrontReset(db, client, plan, null, "wrong", true)).rejects.toThrow(
      /confirmation/
    );
    await expect(
      executeStorefrontReset(db, client, plan, null, db.databaseName, false)
    ).rejects.toThrow(/confirmation/);
    await expect(
      executeStorefrontReset(db, client, plan, null, db.databaseName, true)
    ).rejects.toThrow(/backup/);
  });
  it("round-trips all records and indexes through a verified backup", async () => {
    await fixtures();
    const before = await snapshotDatabase(db);
    const backup = await createVerifiedBackup(before, directory);
    const recovery = client.db("fibio_restore_fixture");
    try {
      const result = await restoreStorefrontBackup(
        recovery,
        backup.filename,
        recovery.databaseName
      );
      expect(result.verified).toBe(true);
      const restored = await snapshotDatabase(recovery);
      expect(restored.collections).toEqual(before.collections);
    } finally {
      const collections = await recovery.collections();
      await Promise.all(collections.map((collection) => collection.deleteMany({})));
    }
  });

  it("preserves indexes and catalog when repeating a verified reset", async () => {
    await fixtures();
    const before = await snapshotDatabase(db);
    const plan = await planStorefrontReset(before);
    const backup = await createVerifiedBackup(before, directory);
    expect(
      (await executeStorefrontReset(db, client, plan, backup, db.databaseName, true)).verified
    ).toBe(true);
    const after = await snapshotDatabase(db);
    for (const name of [
      "users",
      "refreshtokens",
      "products",
      "categories",
      "productvariants",
      "rateLimit",
    ])
      expect(after.collections[name]).toEqual(before.collections[name]);
    for (const [name, entry] of Object.entries(before.collections))
      expect(after.collections[name].indexes).toEqual(entry.indexes);
    const repeated = await planStorefrontReset(after);
    const secondBackup = await createVerifiedBackup(after, directory);
    expect(
      (await executeStorefrontReset(db, client, repeated, secondBackup, db.databaseName, true))
        .deleted
    ).toBe(0);
  });
  it("aborts if records change after backup", async () => {
    await fixtures();
    const snapshot = await snapshotDatabase(db);
    const plan = await planStorefrontReset(snapshot);
    const backup = await createVerifiedBackup(snapshot, directory);
    await db.collection("products").updateOne({}, { $set: { name: "changed" } });
    await expect(
      executeStorefrontReset(db, client, plan, backup, db.databaseName, true)
    ).rejects.toThrow(/changed/);
    expect(await db.collection("customerUser").countDocuments()).toBe(1);
  });

  it("clears approved dummy transactions and orphans, preserves stock and history, and fences concurrent writes", async () => {
    await fixtures();
    const order = new mongoose.Types.ObjectId();
    const product = await db.collection("products").findOne();
    const variant = await db.collection("productvariants").findOne();
    await db.collection("customerSession").insertOne({ userId: "orphan" });
    await db.collection("carts").insertOne({ customer: new mongoose.Types.ObjectId() });
    await db.collection("orders").insertOne({
      _id: order,
      orderNumber: "DUMMY-1",
      payment: { status: "paid" },
      stockDeducted: true,
    });
    await db.collection("shipments").insertOne({ _id: order, status: "delivered" });
    await db.collection("rateLimit").insertOne({ key: "client/phone-number/verify", count: 5 });
    await db.collection("inventorymovements").insertMany([
      {
        product: product._id,
        variant: variant._id,
        order,
        type: "sale",
        quantityChange: -2,
        previousStock: 44,
        newStock: 42,
      },
      {
        product: product._id,
        variant: variant._id,
        user: new mongoose.Types.ObjectId(),
        type: "restock",
        quantityChange: 7,
        previousStock: 35,
        newStock: 42,
      },
    ]);
    const snapshot = await snapshotDatabase(db);
    const plan = await planStorefrontReset(snapshot, { includeDummyTransactions: true });
    expect(plan.blockers).toEqual([]);
    const backup = await createVerifiedBackup(snapshot, directory);
    await verifyBackupRestoration(backup, snapshot);
    let concurrentChecks = false;
    const result = await withWriteFence(
      db,
      snapshot,
      `${backup.filename}.fence.json`,
      (writeFence) =>
        executeStorefrontReset(db, client, plan, backup, db.databaseName, true, {
          writeFence,
          onLocked: async () => {
            await expect(
              db.collection("products").insertOne({ name: "concurrent" })
            ).rejects.toMatchObject({ code: 121 });
            await expect(
              db
                .collection("products")
                .updateOne({ _id: product._id }, { $set: { name: "changed" } }, { maxTimeMS: 150 })
            ).rejects.toBeDefined();
            await expect(
              db.collection("products").deleteOne({ _id: product._id }, { maxTimeMS: 150 })
            ).rejects.toBeDefined();
            concurrentChecks = true;
          },
        })
    );
    expect(result.verified).toBe(true);
    expect(concurrentChecks).toBe(true);
    const after = await snapshotDatabase(db);
    for (const name of [
      "users",
      "refreshtokens",
      "products",
      "productvariants",
      "categories",
      "notifications",
      "notificationtemplates",
    ])
      expect(after.collections[name]).toEqual(snapshot.collections[name]);
    expect(after.collections.inventorymovements.documents).toHaveLength(2);
    const movement = after.collections.inventorymovements.documents.find(
      (row) => row.type === "sale"
    );
    expect(movement.order).toBeUndefined();
    expect(movement.historicalOrderId).toBe(String(order));
    expect(movement.quantityChange).toBe(-2);
    expect(
      after.collections.inventorymovements.documents.find((row) => row.type === "restock")
    ).toEqual(
      snapshot.collections.inventorymovements.documents.find((row) => row.type === "restock")
    );
    expect(after.collections.rateLimit.documents.map((row) => row.key)).toEqual(["shared-fixture"]);
    for (const { collection } of plan.deletion.filter((row) => row.collection !== "rateLimit"))
      expect(await db.collection(collection).countDocuments()).toBe(0);
    for (const [name, entry] of Object.entries(after.collections)) {
      expect(entry.indexes).toEqual(snapshot.collections[name].indexes);
      expect(entry.documents.some((row) => Object.hasOwn(row, fenceField))).toBe(false);
    }
    expect(
      (await planStorefrontReset(after, { includeDummyTransactions: true })).deletion.every(
        (row) => row.count === 0
      )
    ).toBe(true);
    expect((await planStorefrontReset(after)).blockers).toEqual([]);
  }, 30000);

  it("retains dummy-scope ownership blockers and restores validators when an operation fails", async () => {
    await fixtures();
    await db.collection("customerUser").insertOne({ role: "admin" });
    const snapshot = await snapshotDatabase(db);
    const plan = await planStorefrontReset(snapshot, { includeDummyTransactions: true });
    expect(plan.blockers.join(" ")).toMatch(/Administrative/);
    const file = path.join(directory, "failed-fence.json");
    await expect(
      withWriteFence(db, snapshot, file, async () => {
        throw new Error("abort before deletion");
      })
    ).rejects.toThrow(/abort before deletion/);
    expect(await snapshotDatabase(db)).toEqual(snapshot);
  });
});
