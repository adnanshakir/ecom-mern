// Restore to an EMPTY database for recovery verification, never over a live database.
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { runtimeEnv } from "../config/env.js";

export async function restoreStorefrontBackup(db, filename, confirmation) {
  if (confirmation !== db.databaseName)
    throw new Error("Exact restore target confirmation is required");
  if ((await db.listCollections().toArray()).length)
    throw new Error("Restore target must be an empty database");
  const bytes = await readFile(filename);
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    (await readFile(`${filename}.sha256`, "utf8")).trim()
  )
    throw new Error("Backup checksum mismatch");
  const { EJSON } = mongoose.mongo.BSON;
  const archive = EJSON.parse(gunzipSync(bytes).toString(), { relaxed: false });
  for (const [name, { documents, indexes, options }] of Object.entries(archive.collections)) {
    const collection = await db.createCollection(name, options || {});
    if (documents.length) await collection.insertMany(documents);
    for (const { v: _version, ns: _namespace, ...index } of indexes) {
      if (index.name !== "_id_") await collection.createIndexes([index]);
    }
    const restored = await collection.find().sort({ _id: 1 }).toArray();
    if (
      EJSON.stringify(restored, { relaxed: false }) !==
      EJSON.stringify(documents, { relaxed: false })
    )
      throw new Error(`Restoration verification failed: ${name}`);
  }
  return {
    verified: true,
    database: db.databaseName,
    collections: Object.keys(archive.collections).length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    const [filename, confirmation] = process.argv.slice(2);
    if (
      !filename ||
      !confirmation ||
      process.argv.length !== 4 ||
      !runtimeEnv.STOREFRONT_RESTORE_MONGO_URI
    )
      throw new Error(
        "Set STOREFRONT_RESTORE_MONGO_URI and pass <backup> <exact-empty-target-name>"
      );
    client = new mongoose.mongo.MongoClient(runtimeEnv.STOREFRONT_RESTORE_MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    console.log(JSON.stringify(await restoreStorefrontBackup(client.db(), filename, confirmation)));
  } catch (error) {
    console.error(JSON.stringify({ event: "backup.restore_failed", type: error.name }));
    process.exitCode = 1;
  } finally {
    await client?.close();
  }
}
