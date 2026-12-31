export default {
  globalSetup: "<rootDir>/src/tests/mongo.globalSetup.mjs",
  globalTeardown: "<rootDir>/src/tests/mongo.globalTeardown.mjs",
  setupFiles: ["<rootDir>/src/tests/setup.js"],
  testMatch: ["<rootDir>/src/tests/**/*.test.js"],
  coverageProvider: "v8",
  collectCoverageFrom: [
    "src/services/notificationService.js",
    "src/services/notificationTriggers.js",
    "src/services/notificationAudience.js",
    "src/controllers/admin/notification.controller.js",
  ],
  coverageThreshold: {
    "src/services/notificationService.js": { lines: 90, branches: 85 },
    "src/services/notificationTriggers.js": { lines: 90, branches: 85 },
    "src/services/notificationAudience.js": { lines: 90, branches: 85 },
    "src/controllers/admin/notification.controller.js": {
      lines: 90,
      branches: 85,
    },
  },
};
