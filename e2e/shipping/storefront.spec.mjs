import { test, expect, payload } from "./fixtures.mjs";
import { customerPage, noPageOverflow, paymentOrders } from "./workflows.mjs";

test("checkout keeps the latest address when a previous quote returns late", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  const { addresses } = customer.profile;
  expect(
    (
      await customer.call("POST", "/customers/cart/items", {
        variantId: shop.variants[0].id,
        quantity: 2,
      })
    ).ok()
  ).toBe(true);
  await page.goto("/checkout");
  const cod = page.getByRole("radio", { name: "Cash on Delivery" });
  const prepaid = page.getByRole("radio", { name: "Pay online with Razorpay" });
  const submit = page.getByRole("button", { name: "Place order", exact: true });
  await expect(cod).toBeEnabled();
  await cod.click();
  await expect(cod).toBeChecked();
  await expect(submit).toBeEnabled();

  const quote = "**/api/customers/payments/quote";
  const oldQuote = Promise.withResolvers();
  const release = Promise.withResolvers();
  const sent = Promise.withResolvers();
  await page.route(quote, async (route) => {
    if (route.request().postDataJSON().addressId !== addresses[1].id) {
      await route.continue();
      return;
    }
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      oldQuote.resolve(await response.json());
      await release.promise;
      await route.fulfill({ response });
      sent.resolve();
    } catch (error) {
      oldQuote.reject(error);
      sent.resolve(error);
    }
  });

  await page.getByRole("radio", { name: /888888/ }).check();
  try {
    expect((await oldQuote.promise).data.eligibility).toEqual({ prepaid: true, cod: false });
    await expect(submit).toBeDisabled();
    await page.getByRole("radio", { name: /999999/ }).check();
    await expect(page.getByText(/Delivery is unavailable for this pincode/)).toBeVisible();
  } finally {
    release.resolve();
  }
  const deliveryError = await sent.promise;
  if (deliveryError) throw deliveryError;
  await expect(prepaid).toBeDisabled();
  await expect(submit).toBeDisabled();
  await expect(page.getByText(/Delivery is unavailable for this pincode/)).toBeVisible();

  await page.getByRole("radio", { name: /400001/ }).check();
  await expect(submit).toBeEnabled();
  await prepaid.check();
  await expect(page.getByRole("button", { name: "Pay securely" })).toBeEnabled();
  await expect(page.getByText("Cash on Delivery fee", { exact: true })).toHaveCount(0);
  await cod.check();
  await expect(submit).toBeEnabled();
  await expect(page.getByText("Cash on Delivery fee", { exact: true })).toBeVisible();
  expect(await shop.Order.countDocuments()).toBe(0);
});

test("cart updates quantities and reuses a quote when the same address is selected", async ({
  page,
  shop,
}) => {
  const customer = await shop.customer("A", page.request);
  await page.goto("/product/" + shop.products[0].slug + "?variant=" + shop.variants[1].id);
  await page.getByRole("button", { name: "ADD TO CART", exact: true }).click();
  const getCart = async () => payload(await customer.call("GET", "/customers/cart"), 200);
  await expect
    .poll(async () => (await getCart()).items)
    .toMatchObject([{ variantId: shop.variants[1].id, quantity: 1 }]);
  let rates = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/shipping/rates")) rates += 1;
  });
  await page.goto("/cart");
  await page.getByRole("button", { name: "Increase quantity" }).click();
  await expect(page.getByText("Subtotal (2 items)")).toBeVisible();
  await expect(page.getByText("Estimated total", { exact: true })).toBeVisible();
  const destination = page.getByRole("combobox", { name: "Change delivery address" });
  await expect(destination).toContainText("400001");
  await page.clock.install();
  const before = rates;
  await destination.click();
  await page.getByRole("option", { name: /400001/ }).click();
  await page.clock.runFor(350);
  expect(rates).toBe(before);

  await destination.click();
  await page.getByRole("option", { name: /999999/ }).click();
  await expect(page.getByRole("button", { name: "Retry shipping" })).toBeVisible();
  await destination.click();
  await page.getByRole("option", { name: /400001/ }).click();
  await expect(page.getByText("Estimated total", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Decrease quantity" }).click();
  await expect(page.getByText("Subtotal (1 item)")).toBeVisible();
  await page.getByRole("button", { name: "Remove item" }).click();
  await expect(page.getByText("Your cart is empty", { exact: true })).toBeVisible();
  const cart = await getCart();
  expect(cart.items).toEqual([]);
});

test(
  "product serviceability distinguishes destinations and recovers after a failed request",
  {
    tag: "@smoke",
  },
  async ({ page, shop }) => {
    const path = "/api/shipping/serviceability";
    const anonymous = await shop.anonymous();
    expect(
      (await anonymous("POST", "/shipping/serviceability", { pincode: "01234" })).status()
    ).toBe(400);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/product/" + shop.products[0].slug);
    const pincode = page.getByLabel("Delivery options");
    const check = page.getByRole("button", { name: "Check", exact: true });
    await pincode.fill("01234");
    await check.click();
    expect(await pincode.evaluate((input) => input.validity.valid)).toBe(false);

    await page.route("**" + path, (route) => route.abort(), { times: 1 });
    await pincode.fill("400001");
    await check.click();
    await expect(page.getByText("Unable to check delivery. Try again.")).toBeVisible();
    for (const [pin, result] of [
      ["400001", /Delivery available.*COD available.*Prepaid available.*3-5 days/],
      ["888888", /Delivery available.*COD unavailable.*Prepaid available/],
      ["999999", /^Delivery unavailable$/],
    ]) {
      await pincode.fill(pin);
      const response = page.waitForResponse(
        (response) => response.url().endsWith(path) && response.ok()
      );
      await check.click();
      await response;
      await expect(page.getByText(result)).toBeVisible();
    }
    await noPageOverflow(page);
  }
);

test(
  "COD checkout quotes the cart and persists one order and address snapshot",
  {
    tag: "@smoke",
  },
  async ({ page, shop }) => {
    const customer = await shop.customer("A", page.request);
    for (const [variant, quantity] of [
      [shop.variants[0], 2],
      [shop.variants[2], 1],
    ]) {
      const response = await customer.call("POST", "/customers/cart/items", {
        variantId: variant.id,
        quantity,
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
    const prepaid = await shop.quote(customer, "prepaid");
    const cod = await shop.quote(customer);
    expect(cod.pricing.totalPaise - prepaid.pricing.totalPaise).toBe(3000);
    expect(cod.delivery.options[0]).toMatchObject({ courier: "Mock Surface", codFeePaise: 3000 });
    await page.goto("/checkout");
    const codMethod = page.getByRole("radio", { name: "Cash on Delivery" });
    await expect(codMethod).toBeEnabled();
    await codMethod.check();
    await expect(codMethod).toBeChecked();
    const submit = page.getByRole("button", { name: "Place order", exact: true });
    await expect(submit).toBeEnabled();
    await expect(page.getByText("Cash on Delivery fee", { exact: true })).toBeVisible();
    expect(cod.pricing).toMatchObject({
      listSubtotalPaise: 130_000,
      discountPaise: 10_000,
      shippingPaise: 12_500,
      totalPaise: 135_500,
    });
    await expect(page.getByText("₹1,355", { exact: true })).toBeVisible();
    await page.reload();
    await expect(codMethod).toBeEnabled();
    await codMethod.check();
    await expect(codMethod).toBeChecked();
    await expect(submit).toBeEnabled();
    const created = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api" + paymentOrders) && response.request().method() === "POST"
    );
    await submit.click();
    const result = await payload(await created, 201);
    const order = await shop.Order.findById(result.orderId).lean();
    expect(order).toMatchObject({
      orderStatus: "placed",
      payment: { method: "cod", status: "pending" },
      shippingAddress: {
        fullName: "Shipping Customer A",
        postalCode: "400001",
        line1: "Market Road",
      },
      stockDeducted: true,
      productDiscountPaise: 10_000,
    });
    expect(result.total).toBe(cod.pricing.totalPaise / 100);
    expect(await shop.Order.countDocuments()).toBe(1);
    expect(await shop.stock()).toBe(10);
    expect(await shop.stock(shop.variants[2])).toBe(4);
    await page.goto(customerPage(order._id));
    await expect(page.getByText(order.orderNumber, { exact: false }).first()).toBeVisible();
  }
);
