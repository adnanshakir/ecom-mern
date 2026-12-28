// Manual test helper, do not commit to production use.
import { config } from "../config/config.js";
import { logger } from "../config/logger.js";
import mongoose from "mongoose";
import { connectDB } from "../config/db.js";
import { runCartReminders } from "../services/notificationService.js";

async function main() {
  if (config.appEnv !== "development")
    throw new Error("Reminder test helper is local-development only");
  await connectDB();
  try {
    await runCartReminders();
  } finally {
    await mongoose.connection.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    logger.error("debug.cart_reminder_failed", { error: err });
    process.exit(1);
  });
