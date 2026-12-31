import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { test, expect } from "./fixtures.mjs";
import { storefront } from "./environment.mjs";

test("hold an isolated Admin V2 workspace for manual acceptance", async ({ shop }) => {
  test.setTimeout(12 * 60 * 60 * 1000);
  const { default: imagekit } = await import("../../server/src/utils/imagekit.js");
  const upload = imagekit.upload;
  const stopFile = new URL("../../artifacts/regression/stop-manual", import.meta.url);
  imagekit.upload = async ({ fileName }) => ({
    name: fileName,
    url: storefront + "/bata.webp?fixture=" + encodeURIComponent(fileName),
    fileId: "manual-" + fileName,
  });

  try {
    const admin = await shop.operator();
    const categories = await admin("GET", "/categories");
    const parent = (await categories.json()).data[0];
    expect(
      (
        await admin("POST", "/categories", {
          name: "Fixture accessories",
          parent: parent._id,
        })
      ).status()
    ).toBe(201);
    await shop.db.collection("products").insertMany(
      Array.from({ length: 100 }, (_, index) => ({
        name: "Bulk fixture " + String(index + 1).padStart(3, "0"),
        slug: "bulk-fixture-" + index,
        category: shop.products[0].category,
        brand: shop.products[0].brand,
        status: "draft",
        createdAt: new Date(),
        updatedAt: new Date(),
      }))
    );
    const slides = [
      {
        name: "Fixture hero one",
        order: 1,
        image: { url: "/bata.webp" },
        href: "/category/all",
      },
      {
        name: "Fixture hero two",
        order: 2,
        image: { url: "/bata.webp" },
        href: "/product/shipping-test-shirt",
      },
    ];
    expect((await admin("PUT", "/banners/hero", { slides, isActive: true })).status()).toBe(200);
    console.log("Manual Admin V2 ready at " + storefront + "/admin/dashboard");
    while (true) {
      const stop = await access(stopFile).then(
        () => true,
        () => false
      );
      if (stop) break;
      await delay(1000);
    }
  } finally {
    imagekit.upload = upload;
  }
});
