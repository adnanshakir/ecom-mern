import { logger } from "../config/logger.js";
import mongoose from "mongoose";
import User from "../models/admin/user.model.js";
import { config } from "../config/config.js";
import { registerSchema } from "../validations/admin/auth.validation.js";

const seedSuperAdmin = async () => {
  try {
    const input = registerSchema.safeParse({
      name: config.bootstrapAdmin.name,
      email: config.bootstrapAdmin.email,
      password: config.bootstrapAdmin.password,
    });
    if (
      !input.success ||
      input.data.password.length < 16 ||
      Buffer.byteLength(input.data.password) > 72
    ) {
      throw new Error(
        "Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (at least 16 characters and at most 72 UTF-8 bytes)"
      );
    }
    await mongoose.connect(config.mongodbUri);
    await User.init();

    const existing = await User.findOne({ email: input.data.email });
    if (existing) {
      if (existing.role !== "super_admin")
        throw new Error("Bootstrap email belongs to another role");
      console.log("Super admin already exists");
      return;
    }

    await User.create({
      ...input.data,
      role: "super_admin",
    });

    logger.info("admin.seed_created");
  } catch (err) {
    logger.error("admin.seed_failed", { error: err });
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

seedSuperAdmin();
