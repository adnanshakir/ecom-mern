import { test, expect } from "./fixtures.mjs";
import { storefront as testStorefront } from "./environment.mjs";
import { noPageOverflow, signInAdmin } from "./workflows.mjs";

async function capture(page, info, prefix) {
  await page.addStyleTag({ content: "nextjs-portal { visibility: hidden; }" });
  for (const width of [390, 768, 1366, 1920]) {
    await page.setViewportSize({ width, height: 950 });
    await noPageOverflow(page);
    await page
      .getByRole("heading", { level: 1 })
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
    const name = `${prefix}-${width}.png`;
    await page.screenshot({ path: info.outputPath(name), fullPage: true, animations: "disabled" });
  }
}

test("creates six variants with shared defaults, unique SKUs, galleries and cached taxonomy", async ({
  page,
  shop,
}, info) => {
  test.setTimeout(150_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1920, height: 950 });
  await signInAdmin(page, shop.accounts.admin, "/admin/products/new");
  await page.getByLabel("Product title").fill("Catalog editor example");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const checklist = page.locator("details").filter({ has: page.getByText(/^Required to publish/) });
  const checklistToggle = checklist.locator("summary");
  if ((await checklist.getAttribute("open")) === null) await checklistToggle.click();
  await expect(page.getByRole("link", { name: "Add a description." })).toBeVisible();
  await checklistToggle.click();
  await expect(page.getByRole("link", { name: "Add a description." })).toBeHidden();
  for (const [field, name] of [
    ["category", "New catalog category"],
    ["brand", "New catalog brand"],
  ]) {
    await page.getByRole("button", { name: "New " + field, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New " + field });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toBeHidden();
    const label = field[0].toUpperCase() + field.slice(1);
    const picker = page.getByRole("combobox", { name: label, exact: true });
    await expect
      .poll(() => picker.evaluate((select) => select.selectedOptions[0]?.textContent))
      .toBe(name);
  }
  await page.locator(".tiptap").fill("Non-slip workout ball");
  await page.getByRole("checkbox", { name: "This product has variants" }).check();
  for (const [index, [attribute, values]] of [
    ["Colour", "Matcha, Grey"],
    ["Size", "S, M, L"],
  ].entries()) {
    await page.getByRole("button", { name: "Add attribute" }).click();
    await page.getByLabel("Attribute name").nth(index).fill(attribute);
    await page.getByLabel("Values, separated by commas").nth(index).fill(values);
  }
  const defaults = page.getByRole("region", { name: "Shared variant defaults" });
  await defaults.getByLabel("Opening stock", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Generate combinations" }).click();
  const matrix = page.locator('[aria-label="Variant matrix"]');
  await expect(matrix.getByLabel(/ SKU$/)).toHaveCount(6);
  const skus = await matrix
    .getByLabel(/ SKU$/)
    .evaluateAll((fields) => fields.map((field) => field.value));
  expect(new Set(skus).size).toBe(6);
  expect(skus.every((sku) => sku.startsWith("FB-"))).toBe(true);
  await defaults.getByLabel("MRP", { exact: true }).fill("599");
  await defaults.getByLabel("Selling price", { exact: true }).fill("499");
  await defaults.getByLabel("Cost price", { exact: true }).fill("199");
  await defaults.getByRole("combobox", { name: "Apply defaults to" }).selectOption("all");
  await defaults.getByRole("button", { name: "Apply defaults", exact: true }).click();
  await expect(matrix.getByLabel(/ MRP$/)).toHaveCount(6);
  expect(
    await matrix.getByLabel(/ MRP$/).evaluateAll((fields) => fields.map((field) => field.value))
  ).toEqual(Array(6).fill("599"));
  await expect(matrix.getByLabel("Matcha / S MRP", { exact: true })).toHaveValue("599");
  await matrix.getByLabel("Grey / M Selling price", { exact: true }).fill("479");
  await expect(matrix.getByLabel("Grey / L opening stock")).toHaveValue("5");

  let uploads = 0;
  await page.route("**/api/images/upload", (route) => {
    const name = ["bata.webp", "mi.webp"][uploads++];
    return route.fulfill({
      json: { data: [{ url: new URL("/" + name, page.url()).href, fileId: name }] },
    });
  });
  const gallery = page.getByRole("combobox", { name: "Shared variant gallery" });
  const files = [
    { name: "matcha.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) },
    { name: "grey.png", mimeType: "image/png", buffer: Buffer.from([3, 2, 1]) },
  ];
  for (const [index, color] of ["Matcha", "Grey"].entries()) {
    await gallery.selectOption({ label: "Colour · " + color });
    await page
      .locator("#product-gallery")
      .locator("input[type=file]")
      .last()
      .setInputFiles(files[index]);
    await expect(page.getByText(color + " images (1/4)")).toBeVisible();
  }
  expect(uploads).toBe(2);
  await expect(matrix.getByText(/Variant images · Uses (Matcha|Grey) gallery · 1/)).toHaveCount(6);
  const shipping = page.getByRole("region", { name: "Shipping", exact: true });
  await shipping.getByLabel("Packed weight", { exact: true }).fill("200");
  for (const axis of ["Length", "Width", "Height"])
    await shipping.getByLabel(axis + " (cm)").fill("10");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[a-f0-9]{24}$/, { timeout: 45000 });
  const productId = page.url().split("/").at(-1);
  await expect(matrix.getByLabel("Grey / M Selling price")).toHaveValue("479");
  expect(
    await matrix.getByLabel(/ SKU$/).evaluateAll((fields) => fields.map((field) => field.value))
  ).toEqual(skus);
  await expect(matrix.getByRole("link", { name: "Stock history for Grey / M" })).toHaveText("5");
  const panel = page.getByRole("complementary", { name: "Publishing settings" });
  await expect(panel).toHaveCSS("scrollbar-width", "none");
  expect(
    await panel.evaluate((element) => {
      element.scrollTop = 100;
      return element.scrollTop;
    })
  ).toBe(0);
  await page.setViewportSize({ width: 1920, height: 540 });
  await panel.getByText("Search listing", { exact: true }).click();
  const scrolling = await panel.evaluate((element) => {
    const main = element.closest("main");
    const before = main.scrollTop;
    element.scrollTop = element.scrollHeight;
    return { sidebar: element.scrollTop, mainBefore: before, mainAfter: main.scrollTop };
  });
  expect(scrolling.sidebar).toBeGreaterThan(0);
  expect(scrolling.mainAfter).toBe(scrolling.mainBefore);
  await panel.getByText("Search listing", { exact: true }).click();
  const atBottom = await page.locator("main").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    window.scrollTo(0, document.documentElement.scrollHeight);
    const footer = element.querySelector("form footer").getBoundingClientRect();
    return {
      pageScroll: window.scrollY,
      belowFooter: element.getBoundingClientRect().bottom - footer.bottom,
    };
  });
  expect(atBottom.pageScroll).toBe(0);
  expect(atBottom.belowFooter).toBeLessThanOrEqual(25);
  await capture(page, info, "catalog-editor-dark");
  await page
    .getByRole("button", { name: "Switch to light mode" })
    .filter({ visible: true })
    .first()
    .click();
  await capture(page, info, "catalog-editor-light");

  const api = await shop.operator("super_admin");
  const result = (await (await api("GET", "/products/" + productId)).json()).data;
  expect(result.attributeGalleries).toHaveLength(2);
  const storefront = (await (await page.request.get("/api/public/products/" + result.slug)).json())
    .data;
  for (const variant of storefront.variants) {
    const color = variant.options.find((option) => option.name === "Colour").value;
    expect(variant.images[0].url).toContain(color === "Matcha" ? "/bata.webp" : "/mi.webp");
  }
  await page.getByRole("link", { name: "Products", exact: true }).last().click();
  await page.getByRole("button", { name: "Grid view" }).click();
  const card = page.locator("article").filter({ hasText: "Catalog editor example" });
  const image = card.getByRole("link", { name: "View Catalog editor example" }).locator("img");
  await expect(image).toBeVisible();
  const checkbox = card.getByRole("checkbox", { name: "Select Catalog editor example" });
  const indicator = checkbox.locator("..");
  const target = indicator.locator("..");
  await expect(indicator).toHaveCSS("width", "24px");
  await expect(target).toHaveCSS("width", "40px");
  await target.click({ position: { x: 4, y: 4 } });
  await expect(checkbox).toBeChecked();
  await expect(page).toHaveURL(/\/admin\/products\/?$/);
  await target.click({ position: { x: 4, y: 4 } });
  await expect(checkbox).not.toBeChecked();
  for (const width of [390, 768, 1366, 1920]) {
    await page.setViewportSize({ width, height: 950 });
    if (width === 390) {
      await expect.poll(async () => (await page.getByRole("main").boundingBox()).x).toBe(0);
      await expect(page.getByRole("navigation")).toBeHidden();
    }
    const bounds = await image.boundingBox();
    expect(bounds.height).toBeGreaterThan(100);
    await noPageOverflow(page);
    if (width === 390 || width === 1366)
      await page.screenshot({ path: info.outputPath("catalog-grid-" + width + ".png") });
  }
  await page.getByRole("link", { name: "New product" }).click();
  await expect(
    page
      .getByRole("combobox", { name: "Category", exact: true })
      .locator("option", { hasText: "New catalog category" })
  ).toHaveCount(1);
  await expect(
    page
      .getByRole("combobox", { name: "Brand", exact: true })
      .locator("option", { hasText: "New catalog brand" })
  ).toHaveCount(1);
  await page.getByRole("link", { name: "Products", exact: true }).last().click();
  await page.getByRole("link", { name: "Edit Catalog editor example" }).click();
  await expect(matrix.getByLabel("Grey / M Selling price")).toHaveValue("479");
  await expect(matrix.getByText(/Variant images · Uses (Matcha|Grey) gallery · 1/)).toHaveCount(6);
});

test("inventory overview, keyboard adjustment and movement reconciliation", async ({
  page,
  shop,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAdmin(page, shop.accounts.admin, "/admin/inventory");
  await page.getByRole("searchbox", { name: "Search inventory" }).fill("SHIP-0");
  await expect(page.getByRole("button", { name: "Adjust SHIP-0" })).toBeVisible();
  await capture(page, info, "catalog-inventory-dark");
  await page.setViewportSize({ width: 390, height: 950 });
  const trigger = page.getByRole("button", { name: "Adjust SHIP-0" });
  await trigger.focus();
  await trigger.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Adjust stock" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Adjustment quantity").fill("3");
  await sheet.getByLabel("Reference (optional)").fill("PO-TEST");
  await expect(sheet.getByText("15", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("catalog-adjustment-390.png"), fullPage: true });
  await sheet.getByRole("button", { name: "Confirm adjustment" }).click();
  await expect(page.getByText("Stock adjustment saved.")).toBeVisible();
  await page.getByRole("button", { name: "History for SHIP-0" }).click();
  await expect(page.getByText("PO-TEST", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Check reconciliation" }).click();
  await expect(page.getByText(/Actual stock 15.*Ledger stock 3/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("catalog-movements-390.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page
    .getByRole("button", { name: "Switch to light mode" })
    .filter({ visible: true })
    .first()
    .click();
  await capture(page, info, "catalog-inventory-light");
  await page.goto(`/admin/inventory?variant=${shop.variants[0].id}`);
  await expect(page.getByRole("dialog", { name: "Adjust stock" })).toBeVisible();
});

test("reviews mixed activation, fixes shipping and rechecks the selection", async ({
  page,
  shop,
}, info) => {
  const api = await shop.operator();
  const shared = {
    description: "Packable item",
    category: shop.products[0].category.toString(),
    brand: shop.products[0].brand.toString(),
    simpleVariant: { price: 20 },
    images: [{ url: testStorefront + "/bata.webp" }],
  };
  const shippingDefaults = {
    weight: { value: 200, unit: "g" },
    dimensionsCm: { length: 10, width: 10, height: 10 },
  };
  const readyNames = Array.from({ length: 8 }, (_, index) => "Ready for activation " + (index + 1));
  const incomplete = ["Needs packed measurements", "Needs packed weight"];
  for (const name of [...readyNames, ...incomplete]) {
    const measurements =
      name === incomplete[0]
        ? undefined
        : name === incomplete[1]
          ? { dimensionsCm: shippingDefaults.dimensionsCm }
          : shippingDefaults;
    const result = await api("POST", "/products", {
      ...shared,
      name,
      shippingDefaults: measurements,
    });
    expect(result.status()).toBe(201);
  }
  await signInAdmin(page, shop.accounts.admin, "/admin/products");
  await expect(page.getByRole("heading", { name: /^Products/ })).toBeVisible();
  await expect(page.getByText("Download readiness report")).toHaveCount(0);
  await expect(page.getByText("More", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Grid view" }).click();
  for (const name of [...readyNames, ...incomplete]) {
    await page.getByRole("checkbox", { name: "Select " + name, exact: true }).check();
  }
  await page.getByRole("button", { name: "Set active" }).click();
  const dialog = page.getByRole("dialog", { name: "Review product activation" });
  await expect(dialog.getByText("10 selected · 8 ready · 2 need attention")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Enter the packed weight." })).toHaveCount(2);
  for (const width of [390, 768, 1366, 1920]) {
    await page.setViewportSize({ width, height: 950 });
    await noPageOverflow(page);
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    if (width === 390 || width === 1366)
      await dialog.screenshot({ path: info.outputPath(`activation-review-${width}.png`) });
  }
  await dialog.getByRole("button", { name: "Activate 8 ready" }).click();
  await expect(
    dialog.getByText("10 selected · 0 ready · 2 need attention · 8 activated")
  ).toBeVisible();

  const popup = page.waitForEvent("popup");
  await dialog.getByRole("link", { name: /^Edit Needs packed measurements/ }).click();
  const editor = await popup;
  const shipping = editor.getByRole("region", { name: "Shipping", exact: true });
  await expect(shipping.getByRole("heading")).toBeFocused();
  await shipping.getByLabel("Packed weight").fill("200");
  for (const axis of ["Length", "Width", "Height"])
    await shipping.getByLabel(axis + " (cm)").fill("10");
  await editor.getByRole("button", { name: "Update product" }).click();
  await expect(editor.getByText("Product saved", { exact: true })).toBeVisible();
  await editor.close();

  await dialog.getByRole("button", { name: "Recheck products" }).click();
  await dialog.getByRole("button", { name: "Activate 1 ready" }).click();
  await expect(
    dialog.getByText("10 selected · 0 ready · 1 need attention · 9 activated")
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("10 selected", { exact: true })).toBeVisible();
});
