import { expect, payload } from "./fixtures.mjs";

export const paymentOrders = "/customers/payments/orders";
export const shipping = "/shipping";
export const customerPage = (id) => "/account/orders/" + id;
export const adminPage = (id) => "/admin/orders/" + id;
export const stages = [
  ["pickup_scheduled", "packed", "Pickup scheduled"],
  ["picked_up", "shipped", "Picked up"],
  ["in_transit", "shipped", "In transit"],
  ["out_for_delivery", "out_for_delivery", "Out for delivery"],
  ["delivered", "delivered", "Delivered"],
];

export async function book(admin, id) {
  return payload(await admin("POST", shipping + "/create", { orderId: id }), 201);
}

export async function scan(admin, id, status, extra) {
  return payload(await admin("PATCH", `${shipping}/mock/${id}/status`, { ...extra, status }), 200);
}

export async function reachDelivery(admin, id) {
  for (const [status] of stages.slice(0, -1)) await scan(admin, id, status);
}

export async function signInAdmin(page, { email, password }, destination) {
  await page.goto("/admin/login?from=" + encodeURIComponent(destination));
  await page.getByLabel("Email").fill(email);
  await page.getByPlaceholder("Enter your password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(destination + "/?$"), { timeout: 45_000 });
  await expect(page.getByRole("main")).toBeVisible();
}

export async function noPageOverflow(page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1);
}
