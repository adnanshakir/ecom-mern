// Run alongside a local Next dev server using the loopback URLs below.
// All API records live in a disposable MongoDB replica set.
import { connectTestDB, closeTestDB, getTestPhoneOtp } from "../../tests/setup.js";
import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
const storefront = "http://localhost:3137",
  backend = "http://localhost:5137";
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
  ].map(model)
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
    images: [{ url: "https://ik.imagekit.io/test/shirt.jpg" }],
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
    { upsert: true, returnDocument: "after" }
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
      "--no-first-run",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" }
  );
  const port = await waitFor(
    async () => (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0],
    "browser debugging port",
    20000
  );
  const tab = await waitFor(
    async () =>
      (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find(
        (t) => t.type === "page"
      ),
    "test tab"
  );
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const pending = new Map();
  const network = [];
  let id = 0;
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === "Network.requestWillBeSent") network.push(msg.params);
    if (msg.id) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  };
  async function send(method, params = {}) {
    const requestId = ++id,
      result = new Promise((resolve) => pending.set(requestId, resolve));
    socket.send(JSON.stringify({ id: requestId, method, params }));
    const response = await result;
    if (response.error) throw new Error(response.error.message);
    return response.result;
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
  const fill = async (selector, value) => {
    const expression =
      "(()=>{const input=document.querySelector(" +
      JSON.stringify(selector) +
      ");if(!input)return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input," +
      JSON.stringify(value) +
      ");input.dispatchEvent(new Event('input',{bubbles:true}));return true})()";
    await waitFor(() => evalPage(expression), selector);
  };
  try {
    await send("Network.enable");
    await send("Network.setBlockedURLs", {
      urls: ["*://*.razorpay.com/*", "*://*.ithinklogistics.com/*"],
    });
    await navigate("/product/shipping-test-shirt");
    await visible("Delivery options");
    await waitFor(
      () =>
        evalPage(
          "performance.getEntriesByType('resource').some(r=>r.name.includes('/get-session'))"
        ),
      "hydrated storefront"
    );
    await fill("#delivery-pin", "999999");
    await click("Check");
    await visible("Delivery unavailable");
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
        true
      );
    }
    await Customer.updateOne({ _id: customer._id }, { $set: { addresses: [] } });
    await navigate("/cart");
    await visible("Add address to calculate shipping");
    await navigate("/checkout");
    await click("Add address");
    assert.equal(
      await evalPage("document.querySelector('input[name=phone]').value"),
      phoneNumber.slice(3)
    );
    for (const [name, value] of [
      ["fullName", "Test Recipient"],
      ["line1", "42 Market Road"],
      ["city", "Mumbai"],
      ["state", "Maharashtra"],
      ["postalCode", "400001"],
    ])
      await fill("input[name=" + name + "]", value);
    await click("Save address");
    await visible("Delivery available");
    await navigate("/account/profile");
    await visible("My Account");
    await visible("Test Recipient");
    assert.equal(await evalPage("document.body.innerText.includes('Guest User')"), false);
    await click("Add address");
    for (const [name, value] of [
      ["fullName", "Alternate Recipient"],
      ["line1", "8 Market Road"],
      ["city", "Mumbai"],
      ["state", "Maharashtra"],
      ["postalCode", "888888"],
    ])
      await fill("input[name=" + name + "]", value);
    await click("Save address");
    await visible("Alternate Recipient");
    await navigate("/checkout");
    const selectAddress = async (pincode) => {
      await waitFor(
        () =>
          evalPage(
            `!!document.querySelector('input[name=deliveryAddress][aria-label$="${pincode}"]')`
          ),
        "saved pincode"
      );
      await evalPage(
        `document.querySelector('input[name=deliveryAddress][aria-label$="${pincode}"]').click()`
      );
    };
    await selectAddress("888888");
    await visible("Cash on Delivery is unavailable");
    assert.equal(
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[1].disabled"),
      true
    );
    assert.equal(
      await evalPage("document.querySelectorAll('input[name=paymentMethod]')[0].disabled"),
      false
    );
    await evalPage(
      "[...document.querySelectorAll('button')].filter(b=>b.textContent.trim()==='Edit').at(-1).click()"
    );
    await fill("input[name=postalCode]", "999999");
    await click("Save address");
    await visible("Delivery is unavailable for this pincode. Please select another address.");
    await visible("Order summary");
    assert.equal(await evalPage("location.pathname"), "/checkout");
    assert.equal(
      await evalPage(
        "[...document.querySelectorAll('input[name=paymentMethod]')].every(radio=>radio.disabled)"
      ),
      true
    );
    assert.equal(
      await evalPage(
        "[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Pay securely').disabled"
      ),
      true
    );
    await selectAddress("400001");
    await visible("Delivery available");
    await navigate("/cart");
    await visible("Estimated total");
    const rateStart = network.length;
    await evalPage(`document.querySelector('[aria-label="Change delivery address"]').click()`);
    await waitFor(
      () => evalPage("!!document.querySelector('[role=option][aria-selected=true]')"),
      "selected delivery option"
    );
    await evalPage("document.querySelector('[role=option][aria-selected=true]').click()");
    await delay(500);
    assert.equal(
      network.slice(rateStart).filter((request) => request.request.url.endsWith("/shipping/rates"))
        .length,
      0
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
            "!!document.querySelectorAll('input[name=paymentMethod]')[1] && !document.querySelectorAll('input[name=paymentMethod]')[1].disabled"
          ),
        "eligible COD"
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
    await click("Book shipment");
    await visible("Manifest");
    await visible("Processing");
    await visible("MOCK");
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
      assert.equal(await evalPage("!!document.querySelector('img[src*=shirt]')"), true);
      await evalPage(`document.querySelector('a[href="${detailsPath}"]')?.click()`);
      await visible("Download invoice");
      await visible("Picked up");
      assert.equal(await evalPage("document.documentElement.scrollWidth<=innerWidth"), true);
      await evalPage("history.back()");
      await visible("Your orders");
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
      1
    );
    console.log("Canonical routes, legacy 404s, request counts, thumbnails and lifecycle passed");
    // Use a test double on both sides of the checkout. No request can reach Razorpay.
    const nativeFetch = globalThis.fetch;
    let gatewayCreates = 0,
      attemptChecks = 0;
    globalThis.fetch = async (url, opts) => {
      if (!String(url).startsWith("https://api.razorpay.com/")) return nativeFetch(url, opts);
      let data;
      if (url.endsWith("/orders")) {
        gatewayCreates++;
        data = { id: "order_fixture", amount: JSON.parse(opts.body).amount, currency: "INR" };
      } else if (url.endsWith("/orders/order_fixture/payments")) {
        attemptChecks++;
        data = { items: [] };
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
      { upsert: true }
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
      "window.Razorpay=class {constructor(o){this.o=o} on(){} open(){window.lastCheckout=this.o;this.o.modal.ondismiss()}}"
    );
    await click("Pay securely");
    await waitFor(() => evalPage("window.lastCheckout?.amount===60000"), "dismissed test gateway");
    assert.equal((await Variant.findById(variant._id)).stock, 7);
    await evalPage(
      "window.Razorpay=class{constructor(o){this.o=o} on(){} open(){this.o.handler(" +
        JSON.stringify(payment) +
        ")}}"
    );
    await click("Pay securely");
    await visible("Amount paid");
    assert.equal(gatewayCreates, 1);
    assert.equal(attemptChecks, 1);
    assert.equal((await Variant.findById(variant._id)).stock, 6);
    console.log(
      "Prepaid modal dismissal, reconciled retry, capture and stock passed with a gateway test double"
    );
    await navigate("/account/profile");
    await visible("Test Recipient");
    await click("Log out");
    await waitFor(() => evalPage("location.pathname === '/'"), "signed out");
    await navigate("/product/shipping-test-shirt");
    await click("ADD TO CART");
    await visible("Added to cart");
    await navigate("/cart");
    await visible("Sign in to calculate shipping");
    await navigate("/sign-in?from=/account/profile");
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
    await navigate("/cart");
    await visible("Shipping test shirt");
    await visible("Add address to calculate shipping");
    const secondProfile = await Customer.findOne({ _id: { $ne: customer._id } });
    assert.equal((await Cart.findOne({ customer: secondProfile._id })).items[0].quantity, 1);
    console.log(
      "Logout, second OTP login and guest cart merge passed without address or order leakage"
    );
  } catch (e) {
    console.error(
      "View at failure:",
      await evalPage("location.pathname+' '+(document.body?.innerText || '').slice(0,1800)")
    );
    throw e;
  }
} finally {
  socket?.close();
  browser?.kill();
  if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
  await closeTestDB();
}
