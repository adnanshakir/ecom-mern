// Database-local maintenance fence. No HTTP, application hooks or provider clients.
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

export const fenceField = "_fibioCleanupFence";

export function effectiveCollectionOptions(raw = {}) {
  const options = { ...raw };
  if (options.validator && !Object.keys(options.validator).length) delete options.validator;
  if (options.validationLevel === "strict") delete options.validationLevel;
  if (options.validationAction === "error") delete options.validationAction;
  return options;
}

export async function restoreWriteFence(db, journal) {
  if (journal.database !== db.databaseName) throw new Error("Write fence target mismatch");
  const failures = [];
  for (const [name, options] of Object.entries(journal.installed)) {
    try {
      const [current] = await db.listCollections({ name }).toArray();
      if (
        current &&
        isDeepStrictEqual(
          effectiveCollectionOptions(current.options),
          effectiveCollectionOptions(options)
        )
      ) {
        delete journal.installed[name];
        continue;
      }
      if (
        !current ||
        JSON.stringify(current.options?.validator) !== JSON.stringify(journal.validator)
      ) {
        throw new Error("Write fence was changed by another operator");
      }
      await db.command({
        collMod: name,
        validator: options.validator || {},
        validationLevel: options.validationLevel || "strict",
        validationAction: options.validationAction || "error",
        writeConcern: { w: "majority" },
      });
      delete journal.installed[name];
    } catch {
      failures.push(name);
    }
  }
  if (failures.length) throw new Error(`Write fence recovery required for: ${failures.join(", ")}`);
}

export async function withWriteFence(db, snapshot, journalPath, operation) {
  if (snapshot.database !== db.databaseName)
    throw new Error("Write fence snapshot target mismatch");
  const id = randomUUID();
  const journal = {
    database: db.databaseName,
    id,
    validator: {
      $expr: { $eq: [{ $literal: id }, { $literal: "writes-paused-for-storefront-reset" }] },
    },
    installed: {},
  };
  // Write the recovery journal BEFORE changing any collection policy. An interruption can be recovered.
  const persist = () => writeFile(journalPath, JSON.stringify(journal, null, 2), { mode: 0o600 });
  await persist();
  try {
    for (const [name, { options, documents }] of Object.entries(snapshot.collections)) {
      if (options.validationLevel === "constraint" || options.prepareConstraintValidationLevel)
        throw new Error("Constraint validation requires a separate maintenance procedure");
      if (documents.some((row) => Object.hasOwn(row, fenceField)))
        throw new Error("An existing maintenance marker requires operator review");
      journal.installed[name] = options;
      await persist();
      await db.command({
        collMod: name,
        validator: journal.validator,
        validationLevel: "strict",
        validationAction: "error",
        writeConcern: { w: "majority" },
      });
    }
    return await operation({ id, snapshot, validator: journal.validator });
  } finally {
    try {
      await restoreWriteFence(db, journal);
    } finally {
      await persist();
    }
  }
}

export async function recoverWriteFence(db, filename, confirmation) {
  if (confirmation !== db.databaseName)
    throw new Error("Exact database confirmation required for fence recovery");
  const journal = JSON.parse(await readFile(filename, "utf8"));
  await restoreWriteFence(db, journal);
  await writeFile(filename, JSON.stringify(journal, null, 2), { mode: 0o600 });
  return { restored: true, database: db.databaseName };
}
