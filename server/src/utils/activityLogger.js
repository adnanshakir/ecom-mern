import { logger } from "../config/logger.js";
import ActivityLog from "../models/admin/activityLog.model.js";

export const logActivity = async ({ userId, action, resource, resourceId, description }) => {
  try {
    await ActivityLog.create({ user: userId, action, resource, resourceId, description });
  } catch (err) {
    logger.error("operation.error", { details: ["Failed to write activity log:", err.message] });
  }
};
