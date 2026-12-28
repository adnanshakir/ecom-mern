// Run alongside Next dev on localhost:3138 with NEXT_PUBLIC_API_URL=http://localhost:5138/api.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { closeTestDB, connectTestDB, elapseSmsCooldown } from "../setup.js";

const storefront = "http://localhost:3138";
const backend = "http://localhost:5138";
const authPath = "/api/v1/customers/auth";
const requestId = "abcdefabcdefabcdefabcdef";
Object.assign(process.env, {
  FRONTEND_URL: storefront,
  TRUSTED_ORIGINS: storefront,
  BETTER_AUTH_URL: backend,
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: "browser-fixture-key",
  MSG91_OTP_TEMPLATE_ID: "browser-fixture-template",
});

const { default: app } = await import("../../app.js");
const { createCustomerAuth } = await import("../../config/customerAuth.js");
const sent = [];
const authRequests = [];
const failingNumber = "919876500990";
const workingNumber = "919876500991";
let apiServer, browser, socket, profile;

async function until(read, label, timeout = 30000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(100);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}

async function startApi() {
  await createCustomerAuth({
    async smsFetch(url, options) {
      assert.equal(`${url.origin}${url.pathname}`, "https://control.msg91.com/api/v5/otp");
      assert.equal(options.method, "POST");
      assert.equal(options.headers.authkey, "browser-fixture-key");
      assert.equal(url.searchParams.get("template_id"), "browser-fixture-template");
      const recipient = {
        mobile: url.searchParams.get("mobile"),
        otp: url.searchParams.get("otp"),
      };
      sent.push(recipient);
      await delay(450, undefined, { signal: options.signal });
      return recipient.mobile === failingNumber
        ? Response.json({ type: "error", code: 301, message: "Insufficient balance" })
        : Response.json({ type: "success", request_id: requestId });
    },
  });
  apiServer = app.listen(5138, "localhost");
  await once(apiServer, "listening");
}

try {
  await connectTestDB();
  await startApi();
  profile = await mkdtemp(path.join(tmpdir(), "msg91-browser-"));
  browser = spawn(
    process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-background-networking",
      "--disable-sync",
      "--no-default-browser-check",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" }
  );
  const port = await until(async () => {
    const file = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    return file.split("\n")[0].trim();
  }, "the Edge DevTools endpoint");
  const [tab] = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(
    (target) => target.type === "page"
  );
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, "open");
  const pending = new Map();
  let messageId = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (
      message.method === "Network.requestWillBeSent" &&
      message.params.request.method === "POST"
    ) {
      const url = new URL(message.params.request.url);
      if (url.origin === backend && url.pathname.startsWith(authPath))
        authRequests.push(url.pathname);
    }
    const callback = pending.get(message.id);
    if (callback) {
      pending.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message));
      else callback.resolve(message.result);
    }
  });
  const command = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++messageId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await command("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? "Browser script threw");
    return result.result.value;
  };
  const fill = (selector, value) =>
    evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const press = (text) =>
    evaluate(`Array.from(document.querySelectorAll('button'))
    .find((button) => button.textContent.includes(${JSON.stringify(text)})).click()`);
  const text = (value) =>
    until(() => evaluate(`document.body?.innerText.includes(${JSON.stringify(value)})`), value);
  const submitTwice = (selector) =>
    evaluate(`(() => {
    const form = document.querySelector(${JSON.stringify(selector)}).closest('form');
    form.requestSubmit();
    form.requestSubmit();
  })()`);
  const session = () =>
    evaluate(`fetch(${JSON.stringify(`${backend}${authPath}/get-session`)},
    { credentials: 'include' }).then((r) => r.json())`);

  await command("Network.enable");
  await command("Page.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  const login = `${storefront}/sign-in?from=%2Faccount%2Fprofile`;
  await command("Page.navigate", { url: login });
  await text("Continue");
  const screenshotDirectory = path.resolve("../artifacts/auth");
  await mkdir(screenshotDirectory, { recursive: true });
  const capture = async (name) => {
    for (const width of [390, 768, 1366]) {
      await command("Emulation.setDeviceMetricsOverride", {
        width,
        height: width === 390 ? 844 : 900,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      assert.equal(
        await evaluate("document.documentElement.scrollWidth <= window.innerWidth"),
        true
      );
      assert.equal(await evaluate("document.querySelector('footer') === null"), true);
      const screenshot = await command("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await writeFile(
        path.join(screenshotDirectory, `${name}-${width}.png`),
        Buffer.from(screenshot.data, "base64")
      );
    }
  };
  await capture("phone");
  await fill("#signin-phone", "12345");
  await submitTwice("#signin-phone");
  await text("Please enter a valid 10-digit Indian mobile number.");
  await capture("validation");

  await fill("#signin-phone", failingNumber.slice(2));
  await submitTwice("#signin-phone");
  await text("Sending code");
  assert.equal(await evaluate("document.querySelector('#signin-phone').disabled"), true);
  await text("We couldn't send a verification code");
  assert.equal(sent.length, 1);
  await text("Continue in");
  await new Promise((resolve, reject) =>
    apiServer.close((error) => (error ? reject(error) : resolve()))
  );
  await startApi();
  await command("Page.navigate", { url: login });
  await text("Continue");
  await fill("#signin-phone", failingNumber.slice(2));
  await submitTwice("#signin-phone");
  await text("Too many requests");
  await text("Continue in");

  await fill("#signin-phone", workingNumber.slice(2));
  await submitTwice("#signin-phone");
  await text("Verification code");
  assert.equal(sent.length, 2);
  await text("Resend in");
  await capture("otp-countdown");
  assert.equal(
    await evaluate("document.querySelector('#signin-otp').getAttribute('autocomplete')"),
    "one-time-code"
  );
  await evaluate(`(() => {
    const input = document.querySelector('#signin-otp');
    input.focus();
    const data = new DataTransfer(); data.setData('text', '12 34-56');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  await until(
    () => evaluate("document.querySelector('#signin-otp').value === '123456'"),
    "OTP paste support"
  );
  await command("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
  });
  await command("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Backspace",
    code: "Backspace",
    windowsVirtualKeyCode: 8,
  });
  await until(
    () => evaluate("document.querySelector('#signin-otp').value.length === 5"),
    "OTP backspace support"
  );
  await fill("#signin-otp", "");
  assert.equal(
    await evaluate(
      "[...document.querySelectorAll('button')].find(b => b.textContent.includes('Resend in')).disabled"
    ),
    true
  );
  await press("Change");
  await text("Continue in");
  await elapseSmsCooldown();
  await evaluate("{ const original = Date.now.bind(Date); Date.now = () => original() + 61_000; }");
  await text("Continue");
  await submitTwice("#signin-phone");
  await text("Verification code");
  assert.equal(sent.length, 3);
  const activeCode = sent.at(-1).otp;
  await fill("#signin-otp", activeCode === "654321" ? "123456" : "654321");
  await submitTwice("#signin-otp");
  await text("Invalid or expired verification code");
  await fill("#signin-otp", "");
  await capture("invalid-otp");

  await elapseSmsCooldown();
  await evaluate("{ const original = Date.now.bind(Date); Date.now = () => original() + 61_000; }");
  await text("Resend OTP");
  await press("Resend OTP");
  await text("A new verification code was requested");
  const beforeVerify = authRequests.filter((route) => route.endsWith("/verify")).length;
  await fill("#signin-otp", sent.at(-1).otp);
  await submitTwice("#signin-otp");
  await until(() => evaluate("location.pathname === '/account/profile'"), "the sign-in redirect");
  const signedIn = await session();
  assert.equal(signedIn.user.phoneNumber, `+${workingNumber}`);
  assert.equal(authRequests.filter((route) => route.endsWith("/verify")).length, beforeVerify + 1);
  assert.equal(authRequests.filter((route) => route.endsWith("/send-otp")).length, 5);

  await evaluate(`fetch(${JSON.stringify(`${backend}${authPath}/sign-out`)},
    { method: 'POST', credentials: 'include' }).then((r) => r.ok)`);
  assert.equal(await session(), null);
  await command("Emulation.clearDeviceMetricsOverride");
  await command("Page.navigate", { url: login });
  await text("Continue");
  await elapseSmsCooldown();
  await fill("#signin-phone", workingNumber.slice(2));
  await submitTwice("#signin-phone");
  await text("Verification code");
  await fill("#signin-otp", sent.at(-1).otp);
  await submitTwice("#signin-otp");
  await until(
    () => evaluate("location.pathname === '/account/profile'"),
    "the returning customer redirect"
  );
  const returning = await session();
  assert.equal(returning.user.id, signedIn.user.id);
  assert.equal(returning.user.profileId, signedIn.user.profileId);
  assert.equal(sent.length, 5);
  console.log("MSG91 browser smoke passed on mobile and desktop using five stubbed SMS requests.");
} finally {
  socket?.close();
  if (browser && browser.exitCode === null) {
    const exited = once(browser, "exit");
    browser.kill();
    await exited;
  }
  if (
    profile &&
    path.dirname(profile) === path.resolve(tmpdir()) &&
    path.basename(profile).startsWith("msg91-browser-")
  ) {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
  if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
  await closeTestDB();
}
