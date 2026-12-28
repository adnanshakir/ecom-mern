import { startShippingScheduler } from "./src/services/shippingScheduler.js";
import app from "./src/app.js";
import { connectDB } from "./src/config/db.js";
import { createCustomerAuth } from "./src/config/customerAuth.js";
import { config } from "./src/config/config.js";
import { seedNotificationTemplates } from "./src/seed/notificationTemplates.js";
import { startReviewImageCleanup } from "./src/services/reviewImages.js";
import { startNotificationScheduler } from "./src/services/notificationService.js";

const startServer = async () => {
  await connectDB();
  await createCustomerAuth();
  await seedNotificationTemplates();
  startNotificationScheduler();
  startShippingScheduler();
  startReviewImageCleanup();

  app.listen(config.port, () => {
    console.log(`Server running on - ${config.port}`);
  });
};

startServer();
