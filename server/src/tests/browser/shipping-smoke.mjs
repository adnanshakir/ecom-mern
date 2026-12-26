// From client/ in PowerShell, set $env:NEXT_PUBLIC_API_URL='/api' and $env:SERVER_API_URL='http://localhost:5137'.
// Run pnpm dev --hostname localhost --port 3137 so browser API calls use the storefront origin.
// From the repository root, run: node server/src/tests/browser/shipping-smoke.mjs
// All API records live in a disposable MongoDB replica set.
import { connectTestDB, closeTestDB, getTestPhoneOtp } from "../../tests/setup.js";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
const storefront = "http://localhost:3137",
  backend = "http://localhost:5137";
const screenshotDirectory = new URL(
  "../../../../docs/testing/advanced-shipping-screenshots/",
  import.meta.url,
);
Object.assign(process.env, {
  FRONTEND_URL: storefront,
  TRUSTED_ORIGINS: storefront,
  BETTER_AUTH_URL: backend,
  RAZORPAY_MODE: "test",
  RAZORPAY_KEY_ID: "rzp_test_fixture",
  RAZORPAY_KEY_SECRET: "local-fixture",
});
const { default: app } = await import("../../app.js");
const { createCustomerAuth } = await import("../../config/customerAuth.js");
const model = async (path) => (await import("../../models/" + path + ".model.js")).default;
const [Category, Brand, Product, Variant, Customer, Cart, Order] = await Promise.all(
  [
    "admin/category",
    "admin/brand",
    "admin/product",
    "admin/productVariant",
    "customer/customer",
    "customer/cart",
    "customer/order",
  ].map(model),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let apiServer, browser, socket;
async function waitFor(get, label, ms = 90000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const value = await get();
      if (value) return value;
    } catch {}
    await delay(350);
  }
  throw new Error("Timed out waiting for " + label);
}
try {
  await connectTestDB();
  await createCustomerAuth();
  apiServer = app.listen(5137, "localhost");
  await new Promise((resolve, reject) => {
    apiServer.once("listening", resolve);
    apiServer.once("error", reject);
  });
  const category = await Category.create({ name: "Fixtures", slug: "fixtures" });
  const brand = await Brand.create({ name: "Sample", slug: "sample" });
  const product = await Product.create({
    name: "Shipping test shirt",
    slug: "shipping-test-shirt",
    description: "Browser fixture",
    brand: brand._id,
    category: category._id,
    status: "active",
    images: [{ url: storefront + "/bata.webp" }],
  });
  const variant = await Variant.create({
    product: product._id,
    sku: "SAMPLE-1",
    price: 500,
    isActive: true,
    stock: 8,
  });
  const post = (route, data) =>
    fetch(backend + "/api/v1/customers/auth/phone-number/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: storefront },
      body: JSON.stringify(data),
    });
  const phoneNumber = "+919876500111";
  assert.equal((await post("send-otp", { phoneNumber })).status, 200);
  const auth = await post("verify", { phoneNumber, code: await getTestPhoneOtp(phoneNumber) });
  assert.equal(auth.status, 200);
  const { user } = await auth.json();
  const customer = await Customer.findOneAndUpdate(
    { authUserId: user.id },
    {
      $set: {
        addresses: [
          {
            label: "Home",
            fullName: "Test Recipient",
            line1: "42 Market Road",
            city: "Mumbai",
            state: "Maharashtra",
            postalCode: "400001",
            country: "India",
            phone: phoneNumber,
            isDefault: true,
          },
        ],
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  await Cart.create({ customer: customer._id, items: [{ variant: variant._id, quantity: 1 }] });
  const profile = await mkdtemp(path.join(os.tmpdir(), "shipping-browser-"));
  const edge =
    process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  browser = spawn(
    edge,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-background-networking",
      "--disable-sync",
      "--no-default-browser-check",
      "--no-first-run",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  const port = await waitFor(
    async () => (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0],
    "browser debugging port",
    20000,
  );
  const tab = await waitFor(
    async () =>
      (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find(
        (t) => t.type === "page" && t.url === "about:blank",
      ),
    "test tab",
  );
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const pending = new Map();
  const network = [];
  const responses = [];
  const exceptions = [];
  let id = 0;
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === "Network.requestWillBeSent") network.push(msg.params);
    if (msg.method === "Network.responseReceived") {
      const { url, status } = msg.params.response;
      if (url.startsWith(storefront + "/api/")) responses.push([new URL(url).pathname, status]);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params.exceptionDetails;
      exceptions.push(details.exception?.description || details.text);
    }
    if (msg.id) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  };
  async function send(method, params = {}) {
    const requestId = ++id,
      result = new Promise((resolve) => pending.set(requestId, resolve));
    socket.send(JSON.stringify({ id: requestId, method, params }));
    let timeout;
    try {
      const response = await Promise.race([
        result,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Browser did not respond to " + method)),
            method === "Page.navigate" ? 90000 : 45000,
          );
        }),
      ]);
      if (response.error) throw new Error(response.error.message);
      return response.result;
    } finally {
      clearTimeout(timeout);
      pending.delete(requestId);
    }
  }
  const evalPage = async (expression) =>
    (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result
      .value;
  const visible = async (str) =>
    waitFor(() => evalPage("document.body?.innerText.includes(" + JSON.stringify(str) + ")"), str);
  const click = async (text) => {
    const expression =
      "[...document.querySelectorAll('button')].find(b=>!b.disabled && b.textContent.trim()===" +
      JSON.stringify(text) +
      ")";
    await waitFor(() => evalPage("Boolean(" + expression + ")"), text);
    await evalPage(expression + ".click()");
  };
  const navigate = async (pathname) => send("Page.navigate", { url: storefront + pathname });
  const waitForSession = () =>
    waitFor(
      () =>
        evalPage(
          "performance.getEntriesByType('resource').some(r=>r.name.includes('/get-session'))",
        ),
      "hydrated storefront session",
    );
  const resize = (width) =>
    send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 880,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const noOverflow = async () =>
    assert.equal(await evalPage("document.documentElement.scrollWidth <= innerWidth"), true);
  const screenshot = async (name, selector) => {
    if (selector)
      await evalPage(
        `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block: 'center'})`,
      );
    await mkdir(screenshotDirectory, { recursive: true });
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await writeFile(new URL(name + ".png", screenshotDirectory), Buffer.from(data, "base64"));
  };
  const byLabel = (label) =>
    `document.querySelector(${JSON.stringify('[aria-label="' + label + '"]')})`;
  const fill = async (selector, value) => {
    const expression =
      "(()=>{const input=document.querySelector(" +
      JSON.stringify(selector) +
      ");if(!input)return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input," +
      JSON.stringify(value) +
      ");input.dispatchEvent(new Event('input',{bubbles:true}));return true})()";
    await waitFor(() => evalPage(expression), selector);
  };
  const setState = async () => {
    await evalPage("document.querySelector('input[role=combobox]').focus()");
    await send("Input.insertText", { text: "Mahara" });
    await waitFor(
      () =>
        evalPage(
          "[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.trim()==='Maharashtra')",
        ),
      "matching state",
    );
    await evalPage(
      "[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.trim()==='Maharashtra').click()",
    );
  };
  try {
    await send("Page.enable");
    await send("Page.bringToFront");
    await send("Runtime.enable");
    await send("Network.enable");
    const downloadPath = path.join(profile, "downloads");
    await mkdir(downloadPath);
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath });
    await send("Browser.grantPermissions", {
      origin: storefront,
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    });
    await send("Network.setBlockedURLs", {
      urls: ["*://*.razorpay.com/*", "*://*.ithinklogistics.com/*"],
    });
    await navigate("/product/shipping-test-shirt");
    await visible("Delivery options");
    await waitForSession();
    await fill("#delivery-pin", "999999");
    await click("Check");
    await visible("Delivery unavailable");
    assert.equal(
      network.some(({ request }) => request.url.endsWith("/banner-1.webp")),
      false,
    );
    console.log("Guest pincode serviceability passed");
    for (const entry of auth.headers.getSetCookie()) {
      const pair = entry.split(";")[0],
        index = pair.indexOf("=");
      assert.equal(
        (
          await send("Network.setCookie", {
            url: backend,
            name: pair.slice(0, index),
            value: pair.slice(index + 1),
            path: "/",
          })
        ).success,
        true,
      );
    }
    await Customer.updateOne({ _id: customer._id }, { $set: { addresses: [] } });
    await navigate("/cart");
    await visible("Add address to calculate shipping");
    await navigate("/checkout");
    await click("Add address");
    assert.equal(
      await evalPage("document.querySelector('input[name=phone]').value"),
      phoneNumber.slice(3),
    );
    await fill("input[name=fullName]", "Name 123");
    await fill("input[name=phone]", "1234567890");
    await fill("input[name=city]", "New 26723892");
    await fill("input[name=postalCode]", "012345");
    await click("Save address");
    await visible("Enter a valid full name");
    await visible("Enter a valid 10-digit Indian mobile number");
    await visible("Select an Indian state or union territory");
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      if (width > 390)
        assert.equal(
          await evalPage(
            "Math.abs(document.querySelector('input[name=phone]').getBoundingClientRect().top - document.querySelector('input[name=fullName]').getBoundingClientRect().top) < 1",
          ),
          true,
        );
      await screenshot("address-errors-" + width, "form:has(input[name=fullName])");
    }
    assert.equal(
      await evalPage(
        "[...document.querySelectorAll('[role=radio]')].filter(e=>['Home','Work'].includes(e.getAttribute('aria-label'))).every(e=>!e.textContent.trim())",
      ),
      true,
    );
    await evalPage(byLabel("Home") + ".focus()");
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowRight",
      code: "ArrowRight",
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight" });
    await waitFor(
      () => evalPage(byLabel("Work") + ".getAttribute('aria-checked') === 'true'"),
      "keyboard-selectable Work icon",
    );
    const paste = (name, value) =>
      evalPage(`(() => {
      const input = document.querySelector('input[name=' + ${JSON.stringify(name)} + ']');
      input.focus(); input.select();
      const data = new DataTransfer();
      data.setData('text', ${JSON.stringify(value)});
      input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    })()`);
    await paste("phone", "+91 98765-001111");
    await visible("Enter 10 digits or paste a valid +91 number");
    assert.equal(await evalPage("document.querySelector('input[name=phone]').value"), "1234567890");
    await paste("phone", "+91 98765-00111");
    await paste("postalCode", "4000012");
    await visible("Enter up to six digits");
    for (const [name, value] of [
      ["fullName", "Test Recipient"],
      ["line1", "42 Market Road"],
      ["city", "Mumbai"],
      ["postalCode", "400001"],
    ])
      await fill("input[name=" + name + "]", value);
    await setState();
    await click("Save address");
    await visible("Delivery available");
    assert.equal((await Customer.findById(customer._id)).fullName, "Test Recipient");
    await navigate("/account/profile");
    await visible("Test Recipient");
    assert.equal(await evalPage("document.body.innerText.includes('Guest User')"), false);
    await click("Add address");
    assert.equal(
      await evalPage("document.querySelector('input[name=fullName]').value"),
      "Test Recipient",
    );
    assert.equal(
      await evalPage("document.querySelector('input[name=phone]').value"),
      phoneNumber.slice(3),
    );
    for (const [name, value] of [
      ["fullName", "Alternate Recipient"],
      ["line1", "8 Market Road"],
      ["city", "Mumbai"],
      ["postalCode", "888888"],
    ])
      await fill("input[name=" + name + "]", value);
    await setState();
    await click("Save address");
    await visible("Alternate Recipient");
    await navigate("/checkout");
    const selectAddress = async (pincode) => {
      await waitFor(
        () =>
          evalPage(
            `!!document.querySelector('input[name=deliveryAddress][aria-label$="${pincode}"]')`,
          ),
        "saved pincode",
      );
      await evalPage(
        `document.querySelector('input[name=deliveryAddress][aria-label$="${pincode}"]').click()`,
      );
    };
    await selectAddress("888888");
    await visible("Cash on Delivery is unavailable");
    assert.equal(
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[1].disabled"),
      true,
    );
    assert.equal(
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[0].disabled"),
      false,
    );
    await evalPage(
      "[...document.querySelectorAll('button')].filter(b=>b.textContent.trim()==='Edit').at(-1).click()",
    );
    assert.equal(
      await evalPage("document.querySelector('input[name=fullName]').value"),
      "Alternate Recipient",
    );
    await fill("input[name=postalCode]", "999999");
    await click("Save address");
    await visible("Delivery is unavailable for this pincode. Please select another address.");
    await visible("Order summary");
    assert.equal(await evalPage("location.pathname"), "/checkout");
    assert.equal(
      await evalPage(
        "[...document.querySelectorAll('input[name=paymentMethod]')].every(radio=>radio.disabled)",
      ),
      true,
    );
    assert.equal(
      await evalPage(
        "[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Pay securely').disabled",
      ),
      true,
    );
    await selectAddress("400001");
    await visible("Delivery available");
    await navigate("/cart");
    await visible("Estimated total");
    const rateStart = network.length;
    await evalPage(`document.querySelector('[aria-label="Change delivery address"]').click()`);
    await waitFor(
      () => evalPage("!!document.querySelector('[role=option][aria-selected=true]')"),
      "selected delivery option",
    );
    await evalPage("document.querySelector('[role=option][aria-selected=true]').click()");
    await delay(500);
    assert.equal(
      network.slice(rateStart).filter((request) => request.request.url.endsWith("/shipping/rates"))
        .length,
      0,
    );
    console.log("Missing address, address entry and automatic quote passed");
    for (const width of [1366, 768, 390]) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 850,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await navigate("/cart");
      await visible("Estimated total");
      assert.equal(await evalPage("document.documentElement.scrollWidth<=innerWidth"), true);
      await navigate("/checkout");
      await visible("Delivery available");
      await waitFor(
        () =>
          evalPage(
            "!!document.querySelectorAll('input[name=paymentMethod]')[1] && !document.querySelectorAll('input[name=paymentMethod]')[1].disabled",
          ),
        "eligible COD",
      );
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[1].click()");
      await visible("Place order");
      assert.equal(await evalPage("document.documentElement.scrollWidth<=innerWidth"), true);
      console.log(width + "px: cart quote and COD checkout passed");
    }
    await click("Place order");
    await visible("Delivery progress");
    await visible("Payable on delivery");
    const order = await Order.findOne({ customer: customer._id });
    assert.equal(order.payment.method, "cod");
    assert.equal(order.payment.status, "pending");
    assert.equal((await Variant.findById(variant._id)).stock, 7);
    const User = await model("admin/user");
    const credentials = { email: "shipping-qa@example.test", password: "DevelopmentFixture123!" };
    await User.create({ ...credentials, name: "QA Admin", role: "admin" });
    const adminLogin = await fetch(backend + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    });
    assert.equal(adminLogin.status, 200);
    for (const entry of adminLogin.headers.getSetCookie()) {
      const pair = entry.split(";")[0],
        index = pair.indexOf("=");
      await send("Network.setCookie", {
        url: backend,
        name: pair.slice(0, index),
        value: pair.slice(index + 1),
        path: "/",
      });
    }
    const detailsPath = "/account/orders/" + order._id;
    assert.equal(await evalPage("location.pathname"), detailsPath);
    await navigate("/admin/orders");
    await visible(order.orderNumber);
    await evalPage(`document.querySelector('a[href="/admin/orders/${order._id}"]')?.click()`);
    await visible("Book shipment");
    assert.equal(await evalPage("location.pathname"), "/admin/orders/" + order._id);
    await visible("Mock Mumbai warehouse");
    await visible("42 Market Road, Fort");
    await visible("Test Recipient");
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("admin-before-booking-" + width);
    }
    await click("Book shipment");
    await waitFor(
      () => evalPage("Boolean(" + byLabel("Download manifest") + ")"),
      "document icons",
    );
    await visible("Processing");
    await visible("MOCK");
    await click("Cancel shipment");
    await click("Confirm cancel shipment");
    await visible("Rebook shipment");
    await click("Rebook shipment");
    await visible("Previous bookings");
    await send("Page.bringToFront");
    await waitFor(() => evalPage("document.hasFocus()"), "focused storefront fixture tab");
    const copyPosition = await evalPage(`(() => {
      const button = ${byLabel("Copy AWB")};
      button.scrollIntoView({ block: 'center' });
      const bounds = button.getBoundingClientRect();
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    })()`);
    const gesture = { ...copyPosition, button: "left", clickCount: 1 };
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...gesture });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...gesture });
    await visible("AWB copied");
    const activeShipment = await (await model("shipment")).findById(order._id);
    assert.equal(await evalPage("navigator.clipboard.readText()"), activeShipment.awb);
    const beforeDownloads = network.length;
    await evalPage(
      `${byLabel("Download manifest")}.click();${byLabel("Download manifest")}.click()`,
    );
    await waitFor(
      () =>
        network
          .slice(beforeDownloads)
          .some(({ request }) => request.url.includes("/manifest?download=1")),
      "authenticated manifest download",
    );
    await delay(300);
    assert.equal(
      network
        .slice(beforeDownloads)
        .filter(({ request }) => request.url.includes("/manifest?download=1")).length,
      1,
    );
    const manifest = await waitFor(
      () => readFile(path.join(downloadPath, "manifest-" + order._id + ".txt"), "utf8"),
      "downloaded manifest file",
    );
    assert.match(manifest, /MOCK SAMPLE MANIFEST/);
    assert.equal(await evalPage("document.body.innerText.includes('Shipment created')"), false);
    await click("View tracking history");
    await visible("Shipment created");
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("admin-booked-" + width);
    }
    await evalPage("document.querySelector('[title=\"Switch to light mode\"]').click()");
    await waitFor(
      () => evalPage("document.documentElement.classList.contains('light')"),
      "admin light theme",
    );
    await evalPage("document.activeElement.blur()");
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1100, y: 105 });
    await delay(250);
    await noOverflow();
    await screenshot("admin-booked-light-1366");
    await evalPage("document.querySelector('[title=\"Switch to dark mode\"]').click()");
    await click("View tracking history");
    await click("Schedule pickup");
    await click("Simulate pickup");
    await visible("Shipped");
    for (const width of [390, 768, 1366]) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 850,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await navigate("/account/orders");
      await visible(order.orderNumber);
      assert.equal(await evalPage("document.documentElement.scrollWidth<=innerWidth"), true);
      assert.equal(await evalPage("!!document.querySelector('img[src*=bata]')"), true);
      await evalPage(`document.querySelector('a[href="${detailsPath}"]')?.click()`);
      await visible("Download invoice");
      assert.equal(await evalPage("document.body.innerText.includes('Picked up')"), false);
      await click("View tracking history");
      await visible("Picked up");
      assert.equal(await evalPage("document.documentElement.scrollWidth<=innerWidth"), true);
      await evalPage("history.back()");
      await visible("Your orders");
    }
    await navigate(detailsPath);
    await visible("Shipped");
    const { mockControl } = await import("../../services/shipping.js");
    await mockControl(order._id, { status: "in_transit" });
    await mockControl(order._id, { status: "out_for_delivery" });
    const beforeFocus = network.length;
    await evalPage(
      "(() => { const now = Date.now; Date.now = () => now() + 61000; window.dispatchEvent(new Event('focus')); Date.now = now; })()",
    );
    await waitFor(
      () =>
        evalPage(
          "document.querySelector('[aria-current=step]')?.textContent.includes('Out for delivery')",
        ),
      "persisted tracking refresh on focus",
    );
    assert.equal(
      network.slice(beforeFocus).some(({ request }) => request.url.endsWith("/track")),
      false,
    );
    await navigate("/admin/orders/" + order._id);
    await click("Simulate unsuccessful delivery");
    await visible("Customer unavailable");
    const failedAwb = activeShipment.awb;
    assert.notEqual(failedAwb, activeShipment.previousBookings[0].awb);
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("admin-delivery-failure-" + width);
    }
    await navigate("/admin/delivery-exceptions");
    await visible(failedAwb);
    await navigate(detailsPath);
    await visible("Delivery could not be completed.");
    await navigate("/admin/orders/" + order._id);
    await click("Request reattempt");
    await visible("Corrected address");
    await click("Submit reattempt");
    await visible("Delivery reattempt requested");
    await navigate(detailsPath);
    await visible("Another delivery attempt");
    await navigate("/admin/orders/" + order._id);
    await click("Simulate another delivery attempt");
    await click("Simulate delivery");
    await visible("Collection confirmation pending");
    assert.equal(await evalPage("Boolean(" + byLabel("Synchronize shipment") + ")"), false);
    const delivered = await (await model("shipment")).findById(order._id);
    const trackingStart = network.length;
    await navigate(detailsPath);
    await visible("Collection confirmation pending");
    assert.equal(
      await evalPage(
        "document.body.innerText.includes('Payable on delivery') || document.body.innerText.includes('Estimated delivery') || document.body.innerText.includes('Refresh tracking')",
      ),
      false,
    );
    assert.equal(
      await evalPage(
        `document.querySelector('[aria-label="Delivery milestones"] li:last-child time').dateTime === "${delivered.deliveredAt.toISOString()}"`,
      ),
      true,
    );
    assert.equal(
      await evalPage(
        "Boolean(document.querySelector('[aria-label=\"Delivery milestones\"] li:last-child [aria-label=Completed]'))",
      ),
      true,
    );
    assert.equal(
      network.slice(trackingStart).some(({ request }) => request.url.endsWith("/track")),
      false,
    );
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("customer-delivered-" + width);
    }
    for (const legacy of [
      "/orders/" + order._id,
      "/order?orderId=" + order._id,
      "/order",
      "/orders",
    ]) {
      const response = await fetch(storefront + legacy, { redirect: "manual" });
      assert.equal(response.status, 404);
    }
    await navigate(detailsPath);
    await visible("Download invoice");
    const priorLoad = await evalPage("performance.timeOrigin");
    const refreshStart = network.length;
    await send("Page.reload");
    await waitFor(() => evalPage("performance.timeOrigin !== " + priorLoad), "new order document");
    await visible("Download invoice");
    assert.equal(
      network
        .slice(refreshStart)
        .filter((event) => event.request.url.endsWith("/payments/orders/" + order._id)).length,
      1,
    );
    console.log("Canonical routes, legacy 404s, request counts, thumbnails and lifecycle passed");
    await send("Network.setBlockedURLs", {
      urls: [
        "*://*.razorpay.com/*",
        "*://*.ithinklogistics.com/*",
        "*/api/customers/payments/orders/" + order._id,
      ],
    });
    await navigate(detailsPath);
    await visible("We couldn’t load your order right now.");
    await send("Network.setBlockedURLs", {
      urls: ["*://*.razorpay.com/*", "*://*.ithinklogistics.com/*"],
    });
    await click("Retry");
    await visible("Collection confirmation pending");
    await navigate("/admin/orders/" + order._id);
    await click("Simulate collection");
    await visible("Payment collected");
    await navigate("/admin/remittances");
    await visible("Mock remittance summaries");
    await click("Synchronize remittances");
    await visible("Remittance date synchronized.");
    await visible("Reconciled");
    await visible(failedAwb);
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("admin-remittances-" + width);
    }
    await evalPage("document.querySelector('[title=\"Switch to light mode\"]').click()");
    await waitFor(
      () => evalPage("document.documentElement.classList.contains('light')"),
      "remittance light theme",
    );
    await delay(300);
    await screenshot("admin-remittances-light-1366");
    await evalPage("document.querySelector('[title=\"Switch to dark mode\"]').click()");

    async function checkoutCod() {
      await Cart.updateOne(
        { customer: customer._id },
        { $set: { items: [{ variant: variant._id, quantity: 1 }] } },
        { upsert: true },
      );
      await navigate("/checkout");
      await visible("Delivery available");
      await waitFor(
        () =>
          evalPage(
            "!!document.querySelectorAll('input[name=paymentMethod]')[1] && !document.querySelectorAll('input[name=paymentMethod]')[1].disabled",
          ),
        "eligible COD",
      );
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[1].click()");
      await click("Place order");
      await visible("Delivery progress");
      const href = await evalPage("location.pathname");
      return href.split("/").at(-1);
    }
    async function enterDelivery(id) {
      await navigate("/admin/orders/" + id);
      await click("Book shipment");
      await click("Schedule pickup");
      await click("Simulate pickup");
      await click("Simulate transit");
      await click("Simulate out for delivery");
      await click("Simulate unsuccessful delivery");
      await visible("Customer unavailable");
    }
    async function receiveReturn(id, fixture) {
      await click("Request return to origin");
      await visible("Return reason");
      await evalPage(`(() => {
        const input = document.querySelector('textarea[name="reason"]');
        input.value = 'Customer refused delivery';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await click("Confirm return to origin");
      await visible("Return requested");
      await click("Simulate return started");
      await click("Simulate return transit");
      await click("Simulate return delivered");
      const beforeReceipt = (await Variant.findById(variant._id)).stock;
      await click("Confirm warehouse receipt");
      await visible("Inspection notes");
      for (const width of [390, 768, 1366]) {
        await resize(width);
        await noOverflow();
        await screenshot("admin-warehouse-receipt-" + fixture + "-" + width);
      }
      await click("Save inspection");
      await visible("Warehouse receipt confirmed");
      assert.equal((await Variant.findById(variant._id)).stock, beforeReceipt + 1);
      await navigate("/account/orders/" + id);
      await visible("Returned to sender");
      assert.equal(
        await evalPage(
          `Array.from(document.querySelectorAll('[aria-label="Delivery milestones"] li')).some((node) => node.textContent.trim() === 'Delivered')`,
        ),
        false,
      );
      for (const width of [390, 768, 1366]) {
        await resize(width);
        await noOverflow();
        await screenshot("customer-return-" + fixture + "-" + width);
      }
    }
    const codReturn = await checkoutCod();
    await enterDelivery(codReturn);
    await receiveReturn(codReturn, "cod");
    await visible("No payment due");
    assert.equal((await Order.findById(codReturn)).payment.refundStatus, "none");

    const pendingCancellation = await checkoutCod();
    await navigate("/admin/orders/" + pendingCancellation);
    await click("Book shipment");
    await visible("Cancellation response");
    await evalPage(`(() => {
      const select = Array.from(document.querySelectorAll('select')).find((item) =>
        item.closest('label')?.textContent.includes('Cancellation response'));
      select.value = 'pending';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const Shipment = await model("shipment");
    await waitFor(
      async () => (await Shipment.findById(pendingCancellation)).mockCancelOutcome === "pending",
      "pending cancellation configured",
    );
    await click("Cancel order");
    await click("Confirm cancel order");
    await visible("Cancellation pending");
    await navigate("/account/orders/" + pendingCancellation);
    await visible("Cancellation pending");
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("customer-pending-cancellation-" + width);
    }
    await navigate("/admin/orders/" + pendingCancellation);
    await click("Simulate cancellation confirmed");
    await visible("Order cancelled");
    await navigate("/account/orders/" + pendingCancellation);
    await visible("Order cancelled");
    assert.equal((await Order.findById(pendingCancellation)).stockRestored, true);
    console.log(
      "COD reattempt, rebooking, return receipt, remittance and delayed cancellation passed",
    );
    // Use a test double on both sides of the checkout. No request can reach Razorpay.
    const nativeFetch = globalThis.fetch;
    let gatewayCreates = 0,
      attemptChecks = 0,
      refundCreates = 0;
    globalThis.fetch = async (url, opts) => {
      if (!String(url).startsWith("https://api.razorpay.com/")) return nativeFetch(url, opts);
      let data;
      if (url.endsWith("/orders")) {
        gatewayCreates++;
        data = { id: "order_fixture", amount: JSON.parse(opts.body).amount, currency: "INR" };
      } else if (url.endsWith("/orders/order_fixture/payments")) {
        attemptChecks++;
        data = { items: [] };
      } else if (url.endsWith("/payments/pay_fixture/refund")) {
        refundCreates++;
        data = {
          id: "rfnd_fixture",
          payment_id: "pay_fixture",
          amount: 60000,
          status: "processed",
        };
      } else if (url.endsWith("/payments/pay_fixture"))
        data = {
          id: "pay_fixture",
          order_id: "order_fixture",
          amount: 60000,
          currency: "INR",
          status: "captured",
        };
      else throw new Error("Unexpected gateway fixture call");
      return Response.json(data);
    };
    await Cart.updateOne(
      { customer: customer._id },
      { $set: { items: [{ variant: variant._id, quantity: 1 }] } },
      { upsert: true },
    );
    await navigate("/checkout");
    await visible("Pay securely");
    await visible("Delivery available");
    const payment = {
      razorpay_order_id: "order_fixture",
      razorpay_payment_id: "pay_fixture",
      razorpay_signature: createHmac("sha256", "local-fixture")
        .update("order_fixture|pay_fixture")
        .digest("hex"),
    };
    await evalPage(
      "window.Razorpay=class {constructor(o){this.o=o} on(){} open(){window.lastCheckout=this.o;this.o.modal.ondismiss()}}",
    );
    await click("Pay securely");
    await waitFor(() => evalPage("window.lastCheckout?.amount===60000"), "dismissed test gateway");
    assert.equal((await Variant.findById(variant._id)).stock, 7);
    await evalPage(
      "window.Razorpay=class{constructor(o){this.o=o} on(){} open(){this.o.handler(" +
        JSON.stringify(payment) +
        ")}}",
    );
    await click("Pay securely");
    await visible("Amount paid");
    assert.equal(gatewayCreates, 1);
    assert.equal(attemptChecks, 1);
    assert.equal((await Variant.findById(variant._id)).stock, 6);
    const paidOrder = await Order.findOne({ "payment.razorpayOrderId": "order_fixture" });
    await navigate("/admin/orders/" + paidOrder.id + "/invoice");
    await visible("Print order invoice");
    await visible(paidOrder.orderNumber);
    await visible("Shipping test shirt");
    await Shipment.create({
      _id: paidOrder._id,
      mode: "mock",
      status: "cancelled",
      awb: "QA-CANCELLED",
    });
    await navigate("/admin/orders/" + paidOrder.id + "/invoice");
    await visible("Print order invoice");
    assert.equal(
      await evalPage("document.body.innerText.includes('Download carrier invoice')"),
      false,
    );
    await Shipment.deleteOne({ _id: paidOrder._id, awb: "QA-CANCELLED" });
    console.log(
      "Paid order invoices are available without a booking and after carrier cancellation",
    );
    const prepaid = await Order.findOne({
      "payment.razorpayPaymentId": "pay_fixture",
    });
    await enterDelivery(prepaid.id);
    await receiveReturn(prepaid.id, "prepaid");
    assert.equal(refundCreates, 0);
    await navigate("/admin/orders/" + prepaid.id);
    await click("Approve return refund");
    await visible("Review the warehouse receipt");
    for (const width of [390, 768, 1366]) {
      await resize(width);
      await noOverflow();
      await screenshot("admin-return-refund-review-" + width);
    }
    await click("Confirm approve return refund");
    await visible("Refund processed");
    assert.equal(refundCreates, 1);
    await navigate("/account/orders/" + prepaid.id);
    await visible("Refund processed");
    console.log(
      "Prepaid modal dismissal, reconciled retry, capture and stock passed with a gateway test double",
    );
    await navigate("/account/profile");
    await visible("Test Recipient");
    await click("Log out");
    await waitFor(() => evalPage("location.pathname === '/'"), "signed out");
    await waitFor(
      () =>
        evalPage("Boolean(document.querySelector('img[src=\"/banner-1.webp\"]')?.naturalWidth)"),
      "homepage banner loaded",
    );
    for (const asset of ["banner-1", "banner-2", "banner-3", "99", "149", "199", "499"]) {
      assert.equal((await fetch(storefront + "/" + asset + ".webp")).status, 200);
    }
    assert.equal(
      await evalPage("Object.keys(sessionStorage).some(k=>k.startsWith('delivery-address:'))"),
      false,
    );
    await navigate("/product/shipping-test-shirt");
    await waitForSession();
    await click("ADD TO CART");
    await visible("Added to cart");
    await navigate("/cart");
    await visible("Sign in to calculate shipping");
    await navigate("/sign-in?from=/account/profile");
    await waitForSession();
    const secondPhone = "+919876500112";
    await fill("#signin-phone", secondPhone.slice(3));
    await click("Send Verification Code");
    await visible("Enter 6-Digit OTP");
    await fill("input[data-input-otp]", await getTestPhoneOtp(secondPhone));
    await click("Verify Code & Continue");
    await visible("No delivery address saved yet.");
    assert.equal(await evalPage("document.body.innerText.includes('Test Recipient')"), false);
    await navigate("/account/orders");
    await visible("No orders yet.");
    await navigate(detailsPath);
    await visible("Order not found");
    assert.equal(await evalPage(`document.body.innerText.includes("${order.orderNumber}")`), false);
    await screenshot("customer-order-not-found");
    await navigate("/cart");
    await visible("Shipping test shirt");
    await visible("Add address to calculate shipping");
    const secondProfile = await Customer.findOne({ _id: { $ne: customer._id } });
    assert.equal((await Cart.findOne({ customer: secondProfile._id })).items[0].quantity, 1);
    console.log(
      "Logout, second OTP login and guest cart merge passed without address or order leakage",
    );
  } catch (e) {
    console.error(
      "View at failure:",
      await evalPage("location.pathname+' '+(document.body?.innerText || '').slice(0,1800)"),
    );
    console.error("Recent API responses:", responses.slice(-12));
    console.error("Browser exceptions:", exceptions.slice(-3));
    throw e;
  }
} finally {
  socket?.close();
  browser?.kill();
  if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
  await closeTestDB();
}
