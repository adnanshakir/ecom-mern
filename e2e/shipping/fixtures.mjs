import { test as base, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { assertSafeEnvironment, backend, storefront } from "./environment.mjs";
import { gatewayEnv, paymentFixture } from "./payment-fixture.mjs";

const server = "../../server/src/";
const requireServer = createRequire(new URL("../../server/package.json", import.meta.url));
const auth = "/v1/customers/auth";
const checkout = "/customers/payments";
const password = "Shipping-fixture-1!";

async function payload(response, status) {
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json()).data;
}

export function api(request, headers = {}) {
  return (method, path, data) =>
    request.fetch(storefront + "/api" + path, {
      method,
      data,
      headers: { Origin: storefront, ...headers },
      maxRedirects: 0,
    });
}

async function listen(app) {
  const url = new URL(backend);
  return new Promise((resolve, reject) => {
    const listener = app.listen(Number(url.port), url.hostname);
    listener.once("listening", () => resolve(listener));
    listener.once("error", reject);
  });
}

async function model(path) {
  return (await import(server + "models/" + path + ".model.js")).default;
}

export const test = base.extend({
  shippingServer: [
    async ({}, use) => {
      assertSafeEnvironment();
      const testDb = await import(server + "tests/setup.js");
      const gateway = paymentFixture();
      const realFetch = globalThis.fetch;
      const database = "shipping_e2e_" + randomUUID().replaceAll("-", "");
      let listener;
      try {
        const uri = await testDb.connectTestDB(database);
        const mongo = new URL(uri);
        if (
          mongo.protocol !== "mongodb:" ||
          mongo.hostname !== "127.0.0.1" ||
          mongo.username ||
          mongo.password ||
          mongo.pathname !== "/" + database ||
          !mongo.searchParams.has("replicaSet")
        ) {
          throw new Error("Expected the disposable loopback shipping replica set");
        }
        Object.assign(process.env, gatewayEnv, {
          APP_ENV: "development",
          MONGO_URI: uri,
          FRONTEND_URL: storefront,
          BETTER_AUTH_URL: storefront,
          TRUSTED_ORIGINS: storefront,
          COOKIE_SAME_SITE: "lax",
          SHIPPING_FEE_PAISE: "10000",
          POST_DELIVERY_RETURNS_MOCK: "true",
          SHIPPING_BOX_PADDING_CM: "0",
          LOG_LEVEL: "error",
        });
        globalThis.fetch = gateway.fetch;
        const { config } = await import(server + "config/config.js");
        if (
          !config.isTest ||
          config.isProduction ||
          config.mongodbUri !== uri ||
          config.shipping.mode !== "mock" ||
          config.sms.provider !== "mock" ||
          config.razorpay.keyId !== gatewayEnv.RAZORPAY_KEY_ID ||
          config.razorpay.mode !== gatewayEnv.RAZORPAY_MODE
        ) {
          throw new Error("Unsafe effective configuration for shipping tests");
        }
        const { default: app } = await import(server + "app.js");
        const { createCustomerAuth } = await import(server + "config/customerAuth.js");
        await createCustomerAuth();
        listener = await listen(app);
        const db = requireServer("mongoose").connection.db;
        const logs = [];
        function logRequests(req, res) {
          const pathname = new URL(req.url, backend).pathname;
          res.once("finish", () => logs.push(`${res.statusCode} ${req.method} ${pathname}`));
        }
        listener.prependListener("request", logRequests);
        await use({
          db,
          gateway,
          logs,
          getOtp: testDb.getTestPhoneOtp,
          async reset() {
            if (requireServer("mongoose").connection.db !== db || db.databaseName !== database) {
              throw new Error("Refusing to clear a database outside the shipping fixture");
            }
            await testDb.clearTestDB();
            gateway.clear();
            logs.length = 0;
          },
          async restartListener() {
            await new Promise((resolve, reject) =>
              listener.close((error) => (error ? reject(error) : resolve()))
            );
            listener = await listen(app);
            listener.prependListener("request", logRequests);
          },
        });
      } finally {
        try {
          if (listener?.listening) await new Promise((resolve) => listener.close(resolve));
          await testDb.closeTestDB();
        } finally {
          globalThis.fetch = realFetch;
        }
      }
    },
    { scope: "worker", timeout: 90_000 },
  ],
  shop: async ({ shippingServer, playwright }, use, info) => {
    await shippingServer.reset();
    const [Category, Brand, Product, Variant, Customer, User, Order, Shipment, Movement] =
      await Promise.all(
        [
          "admin/category",
          "admin/brand",
          "admin/product",
          "admin/productVariant",
          "customer/customer",
          "admin/user",
          "customer/order",
          "shipment",
          "admin/inventoryMovement",
        ].map(model)
      );
    const [category, brand] = await Promise.all([
      Category.create({ name: "Shipping fixtures", slug: "shipping-fixtures" }),
      Brand.create({ name: "Sample", slug: "shipping-sample" }),
    ]);
    const products = await Product.create(
      ["Shipping test shirt", "Shipping test socks"].map((name) => ({
        name,
        slug: name.toLowerCase().replaceAll(" ", "-"),
        description: "Shipping test fixture",
        brand: brand.id,
        category: category.id,
        status: "active",
        images: [{ url: storefront + "/bata.webp" }],
      }))
    );
    const variants = await Variant.create(
      [
        [0, "Small", 500, 450, 12, 400, { length: 20, width: 12, height: 4 }],
        [0, "Large", 600, 520, 8, 700, { length: 24, width: 16, height: 5 }],
        [1, "Small", 300, 0, 5, 250, { length: 14, width: 12, height: 3 }],
      ].map(([index, size, price, salePrice, stock, grams, dimensionsCm], sku) => ({
        product: products[index].id,
        sku: `SHIP-${sku}`,
        options: [{ name: "Size", value: size }],
        price,
        ...(salePrice && { salePrice }),
        stock,
        weight: { value: grams, unit: "g" },
        dimensionsCm,
        isActive: true,
      }))
    );
    const accounts = {
      super_admin: { email: "owner@shipping.example", password },
      admin: { email: "admin@shipping.example", password },
      staff: { email: "staff@shipping.example", password },
    };
    await User.create(
      Object.entries(accounts).map(([role, account]) => ({ ...account, name: role, role }))
    );
    const requests = [];
    async function newRequest() {
      const request = await playwright.request.newContext();
      requests.push(request);
      return request;
    }

    async function customer(account = "A", request) {
      const call = api(request ?? (await newRequest()));
      const phoneNumber = account === "A" ? "+919876500701" : "+919876500702";
      expect((await call("POST", auth + "/phone-number/send-otp", { phoneNumber })).status()).toBe(
        200
      );
      const code = await shippingServer.getOtp(phoneNumber);
      expect(code).toMatch(/^\d{6}$/);
      const response = await call("POST", auth + "/phone-number/verify", { phoneNumber, code });
      expect(response.status()).toBe(200);
      const { user } = await response.json();
      const profile = await Customer.findOneAndUpdate(
        { authUserId: user.id },
        {
          $set: {
            addresses: [
              ["home", "400001", "Market Road"],
              ["work", "888888", "Station Road"],
              ["home", "999999", "Harbour Road"],
            ].map(([type, postalCode, line1], index) => ({
              type,
              fullName: "Shipping Customer " + account,
              line1,
              city: "Mumbai",
              state: "Maharashtra",
              country: "India",
              phone: phoneNumber,
              postalCode,
              isDefault: index === 0,
            })),
          },
        },
        { returnDocument: "after" }
      );
      return { call, profile, addressId: profile.addresses[0].id };
    }

    async function operator(role = "admin") {
      const request = await newRequest();
      const result = await payload(await api(request)("POST", "/auth/login", accounts[role]), 200);
      return api(request, { Authorization: "Bearer " + result.accessToken });
    }

    const quote = async ({ call, addressId }, paymentMethod = "prepaid", selection = {}) =>
      payload(
        await call("POST", checkout + "/quote", { addressId, paymentMethod, ...selection }),
        200
      );

    async function captureOrder(gatewayOrderId) {
      const request = await newRequest();
      const payment = shippingServer.gateway.capture(gatewayOrderId);
      const event = shippingServer.gateway.webhook("payment.captured", payment);
      const response = await request.post(storefront + "/api/webhooks/razorpay", {
        ...event,
        maxRedirects: 0,
      });
      expect(response.status()).toBe(204);
      return payment;
    }

    async function createOrder(customer, { capture = true, quantity = 2 } = {}) {
      const selection = { variantId: variants[0].id, quantity };
      const priced = await quote(customer, "prepaid", selection);
      const result = await payload(
        await customer.call("POST", checkout + "/orders", {
          ...selection,
          addressId: customer.addressId,
          quoteId: priced.pricing.quoteId,
          idempotencyKey: randomUUID(),
        }),
        201
      );
      if (capture) await captureOrder(result.razorpayOrderId);
      return result;
    }

    try {
      await use({
        ...shippingServer,
        accounts,
        products,
        variants,
        customer,
        operator,
        quote,
        createOrder,
        captureOrder,
        Order,
        Shipment,
        Movement,
        stock: async (variant = variants[0]) => (await Variant.findById(variant.id)).stock,
        anonymous: async () => api(await newRequest()),
      });
    } finally {
      if (info.status !== info.expectedStatus) {
        await info.attach("api.log", {
          body: shippingServer.logs.join("\n"),
          contentType: "text/plain",
        });
      }
      await Promise.all(requests.map((request) => request.dispose()));
    }
  },
  context: async ({ context }, use, info) => {
    const errors = [];
    context.on("weberror", (event) => errors.push(event.error().message));
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === storefront ? route.continue() : route.abort()
    );
    await use(context);
    if (info.status !== info.expectedStatus) {
      await info.attach("browser-errors.log", {
        body: errors.join("\n"),
        contentType: "text/plain",
      });
    }
  },
});

export { expect, payload };
