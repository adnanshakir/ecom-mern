import "./src/config/index.js";
import { logger, startupSummary } from "./src/config/logger.js";
import { startShippingScheduler } from "./src/services/shippingScheduler.js";
import app from "./src/app.js";
import { connectDB } from "./src/config/db.js";
import { createCustomerAuth } from "./src/config/customerAuth.js";
import { config } from "./src/config/config.js";
import { seedNotificationTemplates } from "./src/seed/notificationTemplates.js";
import { startReviewImageCleanup } from "./src/services/reviewImages.js";
import { startNotificationScheduler } from "./src/services/notificationService.js";

const startServer = async () => {
  startupSummary();
  await connectDB();
  await createCustomerAuth();
  await seedNotificationTemplates();
  if (!config.isTest) {
    startNotificationScheduler();
    startShippingScheduler();
    startReviewImageCleanup();
  }
  logger.info("scheduler.status", {
    notificationDisabled: config.isTest || config.schedulerDisabled,
    shippingSyncEnabled: !config.isTest && config.shipping.syncEnabled,
    cancellationReconciliationEnabled:
      !config.isTest && config.shipping.cancellationReconciliationEnabled,
    remittanceSyncEnabled: !config.isTest && config.shipping.remittanceSyncEnabled,
    reviewCleanupEnabled: !config.isTest,
  });

  app.listen(config.port, () => {
    logger.info("application.listening", { port: config.port });
  });
};

startServer().catch((error) => {
  logger.error("application.start_failed", { error });
  process.exitCode = 1;
});
