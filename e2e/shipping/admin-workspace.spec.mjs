import { mkdir, writeFile } from "node:fs/promises";
import { test, expect } from "./fixtures.mjs";
import { noPageOverflow, signInAdmin } from "./workflows.mjs";

test("admin workspace visual baseline", async ({ page, shop }, info) => {
  test.setTimeout(600000);
  const stage = process.env.ADMIN_BASELINE === "before" ? "before" : "after";
  const directory = info.outputPath(stage);
  await mkdir(directory, { recursive: true });
  await signInAdmin(page, shop.accounts.admin, "/admin/dashboard");
  const counts = {};
  const requests = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(path);
  });
  for (const route of [
    "dashboard",
    "products",
    "products/new",
    "inventory",
    "categories",
    "brands",
    "banners",
    "orders",
    "users",
    "csv-import",
  ]) {
    requests.length = 0;
    await page.goto("/admin/" + route);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    counts[route] = requests.slice();
    for (const theme of ["dark", "light"]) {
      const toggle = page
        .getByRole("button", { name: "Switch to " + theme + " mode" })
        .filter({ visible: true })
        .first();
      if (await toggle.count()) await toggle.click();
      for (const width of [390, 768, 1366, 1920]) {
        await page.setViewportSize({ width, height: 950 });
        if (["products", "products/new", "brands", "categories", "banners"].includes(route))
          await noPageOverflow(page);
        await page.screenshot({
          path: directory + "/" + route.replace("/", "-") + "-" + theme + "-" + width + ".png",
          animations: "disabled",
        });
      }
    }
  }
  await writeFile(directory + "/requests.json", JSON.stringify(counts, null, 2));
});
test("select 100 matching products, exclude two across pages and restore exactly 98", async ({
  page,
  shop,
}) => {
  const products = shop.db.collection("products");
  await products.insertMany(
    Array.from({ length: 100 }, (_, index) => ({
      name: "Workspace fixture " + String(index).padStart(2, "0"),
      slug: "workspace-fixture-" + index,
      status: "draft",
    }))
  );
  const unrelated = await products.insertOne({
    name: "Unrelated fixture",
    slug: "unrelated-fixture",
    status: "draft",
  });

  await signInAdmin(page, shop.accounts.admin, "/admin/products");
  await page.goto("/admin/products?search=Workspace&limit=10&sort=az");
  const first = page.getByRole("checkbox", {
    name: "Select Workspace fixture 00",
    exact: true,
  });
  const fourth = page.getByRole("checkbox", {
    name: "Select Workspace fixture 03",
    exact: true,
  });
  await first.check();
  await fourth.click({ modifiers: ["Shift"] });
  await expect(page.getByText("4 selected", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Select visible products" }).check();
  await page.getByRole("button", { name: "Select all matching" }).click();
  await expect(page.getByText("100 selected", { exact: true })).toBeVisible();
  await first.uncheck();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select Workspace fixture 11", exact: true }).uncheck();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("98 product(s)");
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(dialog).toBeHidden();

  const workspace = { name: /^Workspace fixture / };
  expect(await products.countDocuments({ ...workspace, status: "archived" })).toBe(98);
  expect(await products.findOne({ _id: unrelated.insertedId })).toMatchObject({
    status: "draft",
  });
  await page.goto("/admin/products?search=Workspace&status=draft&sort=az");
  await expect(page.getByRole("checkbox", { name: "Select Workspace fixture 00" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Select Workspace fixture 11" })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.reload();
  await expect(page.locator("tbody tr")).toHaveCount(2);

  const archived = await products.find({ ...workspace, status: "archived" }).toArray();
  const admin = await shop.operator();
  const restored = await admin("PATCH", "/products/bulk", {
    ids: archived.map((product) => product._id.toString()),
    updates: { status: "draft" },
  });
  expect(restored.status()).toBe(200);
  expect((await restored.json()).modifiedCount).toBe(98);
  expect(await products.countDocuments({ ...workspace, status: "draft" })).toBe(100);
});

test("description formatting survives save and reopen", async ({ page, shop }) => {
  await signInAdmin(page, shop.accounts.admin, "/admin/products/new");
  await page.getByLabel("Product title").fill("Formatted pencil");
  const description = page.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  await description.fill("Smooth writing");
  await description.press("ControlOrMeta+a");
  await page.getByRole("button", { name: "Bold", exact: true }).click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[a-f0-9]{24}$/, {
    timeout: 45000,
  });
  await page.reload();
  await expect(description.locator("strong")).toHaveText("Smooth writing");
});
test("banner ordering, destination validation and staff permissions", async ({ shop }) => {
  const admin = await shop.operator();
  const staff = await shop.operator("staff");
  const slides = [
    {
      name: "Second",
      order: 2,
      href: "/category/all",
      image: { url: "/banner-2.webp" },
    },
    {
      name: "First",
      order: 1,
      href: "/product/shipping-test-shirt",
      image: { url: "/banner-1.webp" },
    },
  ];
  expect((await staff("PUT", "/banners/hero", { slides })).status()).toBe(403);
  expect((await admin("PUT", "/banners/hero", { slides })).status()).toBe(200);
  const publicCall = await shop.anonymous();
  const read = async () =>
    (await (await publicCall("GET", "/public/banners")).json()).data.hero.slides;
  expect((await read()).map((s) => s.name)).toEqual(["First", "Second"]);
  expect(
    (
      await admin("PUT", "/banners/hero", {
        slides: [{ ...slides[0], href: "invalid destination" }],
      })
    ).status()
  ).toBe(400);
  expect(
    (
      await admin("PUT", "/banners/hero", {
        slides: [{ ...slides[0], isActive: false }, slides[1]],
      })
    ).status()
  ).toBe(200);
  expect((await read()).map((s) => s.name)).toEqual(["First"]);
});

test("reorder hero slides with keyboard and drag, then hide the storefront slot", async ({
  page,
  shop,
}) => {
  const admin = await shop.operator();
  const slides = ["Regression A", "Regression B"].map((name, index) => ({
    name,
    order: index + 1,
    href: "/category/all",
    image: { url: "/banner-1.webp" },
  }));
  expect((await admin("PUT", "/banners/hero", { slides, isActive: true })).status()).toBe(200);
  await signInAdmin(page, shop.accounts.admin, "/admin/banners");
  const firstTitle = (name) => page.getByText("Banner Slide #1 - " + name, { exact: true });
  await expect(firstTitle("Regression A")).toBeVisible();
  await page.getByRole("button", { name: "Move down", exact: true }).first().press("Enter");
  await expect(firstTitle("Regression B")).toBeVisible();
  const handles = page.getByTitle("Drag to reorder", { exact: true });
  await handles.first().dragTo(handles.last());
  await expect(firstTitle("Regression A")).toBeVisible();
  await page.getByRole("button", { name: "Move down", exact: true }).first().press("Enter");
  const save = () => page.getByRole("button", { name: "Save Top Banners" }).click();
  const saveBanner = async () => {
    const result = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" && response.url().endsWith("/banners/hero")
    );
    await save();
    expect((await result).status()).toBe(200);
  };
  await saveBanner();
  await page.reload();
  await expect(firstTitle("Regression B")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("img", { name: "Regression B", exact: true })).toBeVisible();
  await page.goto("/admin/banners");
  await page.getByRole("switch", { name: "Enable Hero Carousel" }).uncheck();
  await saveBanner();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Enable Hero Carousel" })).not.toBeChecked();
  await expect(firstTitle("Regression B")).toBeVisible();
  await page.goto("/");
  await expect(page.locator("img").filter({ visible: true }).first()).toBeVisible();
  await expect(
    page.getByRole("img", {
      name: /Regression [AB]|Browse Fibio Wholesale products|Banner [123]/,
    })
  ).toHaveCount(0);
  expect(await page.locator('img[src*="banner-1.webp"]').count()).toBe(0);
});

test("category and brand count links retain the catalog filter and grid preference", async ({
  page,
  shop,
}) => {
  const { category, brand } = shop.products[0];
  await shop.db
    .collection("categories")
    .updateOne({ _id: category }, { $set: { image: { url: "/missing-fixture-thumbnail.webp" } } });
  await signInAdmin(page, shop.accounts.admin, "/admin/categories");
  const categoryRow = page.getByRole("row").filter({ hasText: "Shipping fixtures" });
  await expect(categoryRow.getByText("SH", { exact: true })).toBeVisible();
  const subtree = categoryRow.locator('a[href^="/admin/products?categoryTree="]');
  await expect(subtree).toHaveText("2");
  await subtree.click();
  await expect(page).toHaveURL(new RegExp("categoryTree=" + category));
  await expect(page.getByRole("checkbox", { name: "Select Shipping test shirt" })).toBeVisible();
  await page.getByRole("button", { name: "Grid view" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Table view" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp("categoryTree=" + category));
  await page.goto("/admin/brands");
  const brandRow = page.getByRole("row").filter({ hasText: "Sample" });
  const total = brandRow.locator('a[href="/admin/products?brand=' + brand + '"]');
  await expect(total).toHaveText("2");
  await total.click();
  await expect(page).toHaveURL(new RegExp("brand=" + brand));
  await expect(page.getByRole("checkbox", { name: "Select Shipping test socks" })).toBeVisible();
});
