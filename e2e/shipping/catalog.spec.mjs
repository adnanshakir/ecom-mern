import { test, expect } from "./fixtures.mjs";
import { noPageOverflow, signInAdmin } from "./workflows.mjs";

async function capture(page, info, prefix) {
  await page.addStyleTag({ content: "nextjs-portal { visibility: hidden; }" });
  for (const width of [390, 768, 1366]) {
    await page.setViewportSize({ width, height: 950 });
    await noPageOverflow(page);
    await page
      .getByRole("heading", { level: 1 })
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
    const name = `${prefix}-${width}.png`;
    await page.screenshot({ path: info.outputPath(name), fullPage: true, animations: "disabled" });
  }
}

test("draft editor, variants and stubbed image upload in both themes", async ({
  page,
  shop,
}, info) => {
  test.setTimeout(150_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAdmin(page, shop.accounts.admin, "/admin/products/new");
  await expect(page.getByRole("heading", { name: "New product" })).toBeVisible();
  await page.getByLabel("Product title").fill("Catalog editor example");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(
    page.getByText("Add a description, category and brand before publishing.")
  ).toBeVisible();
  const productUpload = page
    .getByRole("region", { name: "Basic information" })
    .locator("input[type=file]");
  const upload = "**/api/images/upload";
  const png = { name: "fixture.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) };
  await page.route(
    upload,
    (route) => route.fulfill({ status: 422, json: { message: "Fixture upload failed" } }),
    { times: 1 }
  );
  await productUpload.setInputFiles(png);
  await expect(page.getByText("Fixture upload failed")).toBeVisible();
  await page.route(upload, (route) =>
    route.fulfill({
      json: { data: [{ url: new URL("/bata.webp", page.url()).href, fileId: "fixture-only" }] },
    })
  );
  await productUpload.setInputFiles(png);
  await expect(page.getByText("Primary image", { exact: true })).toBeVisible();
  const basic = page.getByRole("region", { name: "Basic information" });
  await page.route(upload, (route) =>
    route.fulfill({
      json: { data: [{ url: new URL("/second.webp", page.url()).href, fileId: "second" }] },
    })
  );
  await productUpload.setInputFiles(png);
  const photos = basic.locator("[data-tile]");
  await expect(photos).toHaveCount(2);
  await photos.last().locator("button").first().dragTo(photos.first());
  await expect(photos.first().locator("img")).toHaveAttribute("src", /second/);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[a-f0-9]{24}$/, { timeout: 45_000 });
  await page.getByRole("checkbox", { name: "This product has variants" }).check();
  await page.getByRole("button", { name: "Add attribute" }).click();
  await page.getByLabel("Attribute name").fill("Size");
  await page.getByLabel("Values, separated by commas").fill("Small, Large");
  await page.getByRole("button", { name: "Generate combinations" }).click();
  await expect(page.getByText("Small · Automatic SKU · Active", { exact: true })).toBeVisible();
  await page.getByText("Update active variants in bulk").click();
  await page.getByLabel("Bulk MRP (₹)").fill("199");
  await page.getByRole("button", { name: "Apply to active variants" }).click();
  const small = page
    .locator("details")
    .filter({ has: page.getByText("Small · Automatic SKU · Active", { exact: true }) })
    .last();
  await small.locator("summary").first().click();
  await small.locator("input[type=file]").setInputFiles(png);
  await expect(small.locator("[data-tile]")).toHaveCount(1);
  const shipping = page.getByRole("region", { name: "Shipping", exact: true });
  await shipping.getByLabel("Packed weight").fill("200");
  for (const axis of ["Length", "Width", "Height"])
    await shipping.getByLabel(axis + " (cm)").fill("10");
  await shipping.locator("summary").filter({ hasText: "Large" }).click();
  await shipping.getByLabel("Custom weight").last().check();
  await shipping.getByLabel("Packed weight").last().fill("350");
  await page.getByRole("button", { name: "Update product" }).click();
  await expect(page.getByText("Product saved", { exact: true })).toBeVisible();
  await expect(page.locator("summary").filter({ hasText: /Small · FB-/ })).toBeVisible();
  await page.reload();
  await expect(photos.first().locator("img")).toHaveAttribute("src", /second/);
  await expect(shipping.locator("summary").filter({ hasText: /Large.*350 g/ })).toBeVisible();
  await expect(shipping.locator("summary").filter({ hasText: /Small.*200 g/ })).toBeVisible();
  await capture(page, info, "catalog-editor-dark");
  await page
    .getByRole("button", { name: "Switch to light mode" })
    .filter({ visible: true })
    .first()
    .click();
  await capture(page, info, "catalog-editor-light");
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
