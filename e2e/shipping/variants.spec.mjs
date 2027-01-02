import { test, expect } from "./fixtures.mjs";
import { storefront } from "./environment.mjs";
import { noPageOverflow, signInAdmin } from "./workflows.mjs";

const image = (file, altText) => ({ url: storefront + "/" + file + ".webp", altText });
const grey = [image("bata", "Grey mouse front"), image("mi", "Grey mouse back")];
const blue = [image("wow", "Blue mouse front"), image("nivea", "Blue mouse back")];
const generic = [image("wildstone", "Product fallback")];
const colour = (value) => ({ name: "cOLouR", value });
const size = (value) => ({ name: "Size", value });
const description =
  "<p><strong>Product features</strong></p>" +
  Array.from(
    { length: 30 },
    (_, i) => `<p>Feature ${i + 1}: built for regular use at home and at work.</p>`
  ).join("");

async function seed(shop, { name, slug, variants, status = "active", optionTypes }) {
  const { _id: id, brand, category } = shop.products[0];
  const { insertedId } = await shop.db.collection("products").insertOne({
    name,
    slug,
    description,
    status,
    brand,
    category,
    optionTypes,
    images: generic,
    keyFeatures: "Compact and easy to use",
    shippingDefaults: {
      weight: { value: 300, unit: "g" },
      dimensionsCm: { length: 20, width: 10, height: 5 },
    },
  });
  const inserted = await shop.db.collection("productvariants").insertMany(
    variants.map((variant, position) => ({
      product: insertedId,
      price: 1299,
      stock: 10,
      isActive: true,
      createdAt: new Date(id.getTimestamp().getTime() + position),
      ...variant,
    }))
  );
  return { id: insertedId.toString(), variants: Object.values(inserted.insertedIds).map(String) };
}

function mouse(shop, status) {
  return seed(shop, {
    name: "Wireless mouse",
    slug: "wireless-mouse",
    status,
    variants: [
      { options: [colour("Grey")], sku: "MOUSE-GREY", salePrice: 999, images: grey },
      {
        options: [colour("Blue")],
        sku: "MOUSE-BLUE",
        salePrice: 1049,
        images: blue,
        minPurchaseQuantity: 2,
        maxPurchaseQuantity: 3,
      },
    ],
  });
}

test("mouse cards isolate the gallery, invalidate delivery, and submit the selected variant", async ({
  page,
  shop,
}, info) => {
  const fixture = await mouse(shop);
  await page.goto("/product/wireless-mouse?variant=" + fixture.variants[0]);
  const choices = page.getByRole("group", { name: /^colour/i });
  const greyOption = choices.getByRole("radio", { name: "Grey", exact: true });
  const blueOption = choices.getByRole("radio", { name: "Blue", exact: true });
  const greyCard = greyOption.locator("..");
  const blueCard = blueOption.locator("..");
  await expect(greyOption).toBeChecked();
  await expect(greyCard).toContainText("999");
  await expect(blueCard).toContainText("1,049");
  await expect(blueCard.locator("s")).toContainText("1,299");
  await expect(blueCard.locator("img")).toHaveAttribute("src", /wow\.webp/);
  const normalBorder = await blueCard.evaluate((node) => getComputedStyle(node).borderColor);
  const gallery = page.getByRole("group", { name: "Product images" });
  await gallery.getByRole("button", { name: "Select image 2 of Wireless mouse" }).click();
  await expect(gallery.locator("img[alt]:not([alt=''])")).toHaveAttribute("src", /mi\.webp/);

  const pin = page.getByLabel("Delivery options");
  const check = page.getByRole("button", { name: "Check", exact: true });
  await pin.fill("400001");
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/shipping/serviceability",
    async (route) => {
      await gate;
      await route
        .fulfill({ json: { data: { serviceable: true, estimatedDelivery: "Stale estimate" } } })
        .catch(() => {});
    },
    { times: 1 }
  );
  const pending = page.waitForRequest("**/api/shipping/serviceability");
  await check.click();
  expect((await pending).postDataJSON()).toMatchObject({
    variantId: fixture.variants[0],
    quantity: 1,
  });
  await greyOption.focus();
  await greyOption.press("ArrowRight");
  release();
  await expect(blueOption).toBeChecked();
  await expect
    .poll(() => blueCard.evaluate((node) => getComputedStyle(node).borderColor))
    .not.toBe(normalBorder);
  await expect(gallery.locator("img[alt]:not([alt=''])")).toHaveAttribute("src", /wow\.webp/);
  await expect(
    gallery.locator("img[src*='bata.webp'], img[src*='mi.webp'], img[src*='wildstone.webp']")
  ).toHaveCount(0);
  await gallery.getByRole("button", { name: "Select image 2 of Wireless mouse" }).click();
  await expect(gallery.locator("img[alt]:not([alt=''])")).toHaveAttribute("src", /nivea\.webp/);
  await expect(page.getByText("MOUSE-BLUE", { exact: true })).toBeVisible();
  await expect(page.getByText("19% off", { exact: true })).toBeVisible();
  await expect(page.getByText("Stale estimate")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Decrease quantity" })).toBeDisabled();
  const increase = page.getByRole("button", { name: "Increase quantity" });
  await increase.click();
  await expect(increase).toBeDisabled();
  const newCheck = page.waitForRequest("**/api/shipping/serviceability");
  await check.click();
  expect((await newCheck).postDataJSON()).toMatchObject({
    variantId: fixture.variants[1],
    quantity: 3,
  });
  await expect(page.getByText(/Delivery available/)).toBeVisible();

  await page.addStyleTag({ content: "nextjs-portal { visibility: hidden; }" });
  await gallery.getByRole("button", { name: "Select image 1 of Wireless mouse" }).click();
  for (const width of [390, 768, 1366, 1920]) {
    await page.setViewportSize({ width, height: 950 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await noPageOverflow(page);
    await page.screenshot({ path: info.outputPath(`mouse-${width}.png`), animations: "disabled" });
  }
  await page.getByRole("button", { name: "ADD TO CART", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem("ecommerce_guest_cart") || "[]"))
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ variantId: fixture.variants[1], quantity: 3 }),
      ])
    );
  await page.getByRole("button", { name: /buy now/i }).click();
  await expect(page).toHaveURL(/\/sign-in\?from=/);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("fibio:buy-now")))).toEqual({
    variantId: fixture.variants[1],
    quantity: 3,
  });
});

test("four attributes retain compatible choices and block missing or inactive combinations", async ({
  page,
  shop,
}) => {
  const product = (value, fit = "Regular") => [
    size(value),
    { name: "Fit", value: fit },
    { name: "Fabric", value: "Cotton" },
  ];
  const shirt = await seed(shop, {
    name: "Cotton T-shirt",
    slug: "cotton-shirt",
    variants: [
      {
        options: [colour("Grey"), ...product("Small")],
        sku: "GREY-S",
        salePrice: 400,
        images: grey,
      },
      {
        options: [colour("Grey"), ...product("Large")],
        sku: "GREY-L",
        salePrice: 480,
        images: grey,
        stock: 0,
      },
      {
        options: [colour("Blue"), ...product("Large")],
        sku: "BLUE-L",
        salePrice: 550,
        images: blue,
      },
      { options: [colour("Blue"), ...product("Small")], sku: "BLUE-S-INACTIVE", isActive: false },
      { options: [colour("Blue"), ...product("XL")], sku: "BLUE-XL", salePrice: 650 },
      ...["Black", "White", "Green", "Orange", "Purple", "Teal", "Navy", "Red"].map((value) => ({
        options: [colour(value), ...product("Large")],
        sku: "SHIRT-" + value.toUpperCase(),
      })),
    ],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/product/cotton-shirt?variant=" + shirt.variants[0]);
  const colourRail = page.getByRole("group", { name: /^colour/i }).locator(":scope > div");
  expect(await colourRail.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  const small = page.getByRole("radio", { name: "Small", exact: true });
  const blueOption = page.getByRole("radio", { name: "Blue", exact: true });
  const add = page.getByRole("button", { name: "ADD TO CART", exact: true });
  await expect(blueOption.locator("..")).toContainText(/550.*650/);
  await expect(async () => {
    await blueOption.check();
    await expect(page.getByText("Combination unavailable", { exact: true })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 10_000 });
  await expect(small).toBeChecked();
  await expect(add).toBeDisabled();
  await page.getByRole("radio", { name: "Large", exact: true }).check();
  await expect(page.getByText("BLUE-L", { exact: true })).toBeVisible();
  await expect(add).toBeEnabled();
  await page.getByRole("radio", { name: "Grey", exact: true }).check();
  await expect(page.getByRole("radio", { name: "Large", exact: true })).toBeChecked();
  await expect(page.getByText("Out of stock", { exact: true }).first()).toBeVisible();
  await expect(add).toBeDisabled();
  await blueOption.check();
  await page.getByRole("radio", { name: "XL", exact: true }).check();
  await expect(
    page.getByRole("group", { name: "Product images" }).getByAltText("Product fallback")
  ).toBeVisible();
  await noPageOverflow(page);
});

test("delivery and checkout validate selected jeans and a simple pencil", async ({
  page,
  shop,
}) => {
  const jeans = await seed(shop, {
    name: "Indigo jeans",
    slug: "indigo-jeans",
    variants: [
      { options: [size("30")], sku: "JEANS-30", weight: { value: 450, unit: "g" } },
      { options: [size("34")], sku: "JEANS-34", weight: { value: 800, unit: "g" } },
    ],
  });
  const pencil = await seed(shop, {
    name: "Pencil",
    slug: "pencil",
    variants: [{ sku: "PENCIL", price: 10 }],
  });
  await page.goto("/product/pencil");
  await expect(page.getByText("PENCIL", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  const anonymous = await shop.anonymous();
  const quote = (variantId, quantity) =>
    anonymous("POST", "/shipping/serviceability", {
      productId: jeans.id,
      variantId,
      quantity,
      pincode: "400001",
    });
  expect((await quote(pencil.variants[0], 1)).status()).toBe(404);
  expect((await quote(jeans.variants[0], 11)).status()).toBe(422);
  expect((await quote(jeans.variants[1], 1)).status()).toBe(200);
  const customer = await shop.customer();
  const [small, large] = await Promise.all(
    jeans.variants.map((variantId) => shop.quote(customer, "prepaid", { variantId, quantity: 1 }))
  );
  expect(small.delivery.parcel.weightKg).toBe(0.45);
  expect(large.delivery.parcel.weightKg).toBe(0.8);
});

test("draft preview scrolls independently and keeps the editor changes private", async ({
  context,
  page,
  shop,
}, info) => {
  const draft = await mouse(shop, "draft");
  const products = shop.db.collection("products");
  const before = await products.findOne({ slug: "wireless-mouse" });
  await signInAdmin(page, shop.accounts.admin, "/admin/products/" + draft.id);
  await page.addStyleTag({ content: "nextjs-portal { visibility: hidden; }" });
  const title = page.getByLabel("Product title");
  await title.fill("Unsaved wireless mouse");
  const preview = page.getByRole("button", { name: "Preview draft" });
  const writes = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && /^\/api\/(products|customers\/(cart|payments))\b/.test(path))
      writes.push(path);
  });
  await preview.click();
  const dialog = page.getByRole("dialog", { name: "Product preview" });
  const close = dialog.getByRole("button", { name: "Close" });
  const scroll = dialog.getByRole("region", { name: "Preview content" });
  await expect(dialog.getByRole("heading", { name: "Unsaved wireless mouse" })).toBeVisible();
  await expect(dialog.locator("strong", { hasText: "Product features" })).toBeVisible();
  await dialog.getByRole("radio", { name: "Blue" }).check();
  const gallery = dialog.getByRole("group", { name: "Product images" });
  await expect(gallery.locator("img[alt]:not([alt=''])")).toHaveAttribute("src", /wow\.webp/);
  await expect(
    gallery.locator("img[src*='bata.webp'], img[src*='mi.webp'], img[src*='wildstone.webp']")
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: /buy now|add to cart|check delivery/i })
  ).toHaveCount(0);
  for (const theme of ["dark", "light"]) {
    if (theme === "light") {
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "Switch to light mode" })
        .filter({ visible: true })
        .first()
        .click();
      await preview.click();
    }
    for (const width of [390, 768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 700 });
      await noPageOverflow(page);
      expect(await scroll.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      const rect = await close.boundingBox();
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.height).toBeLessThan(700);
      expect(rect.x + rect.width).toBeLessThan(width);
      expect(
        await page.evaluate(() =>
          [document.body, document.documentElement].some((node) =>
            ["hidden", "clip"].includes(getComputedStyle(node).overflowY)
          )
        )
      ).toBe(true);
      await page.screenshot({
        path: info.outputPath(`preview-${theme}-${width}.png`),
        animations: "disabled",
      });
    }
  }
  await scroll.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  expect(await scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await close.click();
  await expect(preview).toBeFocused();
  await preview.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  expect(await products.findOne({ slug: "wireless-mouse" })).toEqual(before);
  expect(writes).toEqual([]);
  const anonymous = await shop.anonymous();
  expect((await anonymous("GET", "/public/products/wireless-mouse")).status()).toBe(404);
  expect(await page.evaluate(() => localStorage.getItem("ecommerce_guest_cart"))).toBeNull();

  const newPage = await context.newPage();
  await newPage.goto("/admin/products/new");
  await newPage.getByLabel("Product title").fill("Unsaved product without a price");
  await newPage.getByRole("button", { name: "Preview draft" }).click();
  const newPreview = newPage.getByRole("dialog", { name: "Product preview" });
  await expect(
    newPreview.getByRole("heading", { name: "Unsaved product without a price" })
  ).toBeVisible();
  await expect(newPreview.getByText("Price unavailable")).toBeVisible();
  expect(await products.countDocuments({ name: "Unsaved product without a price" })).toBe(0);
});
