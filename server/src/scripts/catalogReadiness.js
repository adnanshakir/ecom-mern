import "../config/env.js";
import mongoose from "mongoose";
import { catalogReadinessReport } from "../services/catalogReadiness.js";
import { writeFile } from "node:fs/promises";

const uri = process.env.CATALOG_REPORT_MONGO_URI || process.env.MONGO_URI;
if (!uri) {
  console.error("Catalog readiness requires a MongoDB URI.");
  process.exitCode = 1;
} else {
  try {
    await mongoose.connect(uri, {
      autoCreate: false,
      autoIndex: false,
      serverSelectionTimeoutMS: 8_000,
    });
    const { products, ...summary } = await catalogReadinessReport();
    if (process.argv[2]) {
      await writeFile(process.argv[2], JSON.stringify({ ...summary, products }, null, 2) + "\n", {
        flag: "wx",
      });
    }
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(
      `Catalog readiness could not finish (${error.name}${error.code ? ` ${error.code}` : ""}).`
    );
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
