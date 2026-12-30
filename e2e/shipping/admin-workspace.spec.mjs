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
test("select matching products across pages, exclude one and archive the frozen selection", async ({
  page,
  shop,
}) => {
  const admin = await shop.operator();
  for (let i = 0; i < 12; i++)
    expect(
      (
        await admin("POST", "/products", {
          name: "Workspace fixture " + String(i).padStart(2, "0"),
        })
      ).status()
    ).toBe(201);
  await signInAdmin(page, shop.accounts.admin, "/admin/products");
  await page.goto("/admin/products?search=Workspace&limit=10&sort=az");
  await page.getByRole("checkbox", { name: "Select visible products" }).check();
  await page.getByRole("button", { name: "Select all matching" }).click();
  await expect(page.getByText("12 selected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select Workspace fixture 11", exact: true }).uncheck();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("11 product(s)");
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.goto("/admin/products?search=Workspace&status=draft");
  await expect(page.getByRole("checkbox", { name: "Select Workspace fixture 11" })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(1);
});

test("description formatting survives save and reopen", async ({ page, shop }) => {
  await signInAdmin(page, shop.accounts.admin, "/admin/products/new");
  await page.getByLabel("Product title").fill("Formatted pencil");
  const description = page.getByRole("textbox", { name: "Description", exact: true });
  await description.fill("Smooth writing");
  await description.press("ControlOrMeta+a");
  await page.getByRole("button", { name: "Bold", exact: true }).click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/admin\/products\/[a-f0-9]{24}$/, { timeout: 45000 });
  await page.reload();
  await expect(description.locator("strong")).toHaveText("Smooth writing");
});
test("banner ordering, destination validation and staff permissions", async ({ shop }) => {
  const admin = await shop.operator();
  const staff = await shop.operator("staff");
  const slides = [
    { name: "Second", order: 2, href: "/category/all", image: { url: "/banner-2.webp" } },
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
