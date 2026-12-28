import assert from "node:assert/strict";
import test from "node:test";
import { getSafeRedirectUrl } from "../src/lib/redirect.js";
import { validatePublicApiUrl } from "../src/lib/publicEnvironment.mjs";
import { loadBuildEnvironment } from "../src/lib/buildEnvironment.mjs";

test("preserves intended storefront destinations and rejects open redirects", () => {
  for (const path of ["/cart", "/checkout?direct=1", "/wishlist", "/product/mug#reviews"])
    assert.equal(getSafeRedirectUrl(path), path);
  for (const path of [
    null,
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/%5Cevil.example",
    "/%2Fevil.example",
    "/sign-in",
    "/admin/users",
    "/%0a/evil",
    "/..//evil.example",
    "/a/..//evil.example",
    "/%2e%2e//evil.example",
    "%",
  ])
    assert.equal(getSafeRedirectUrl(path), "/");
});

test("accepts only a same-origin proxy or an exact API URL", () => {
  assert.equal(validatePublicApiUrl("/api", true), "/api");
  assert.equal(validatePublicApiUrl("https://api.fibio.in/api", true), "https://api.fibio.in/api");
  for (const url of [
    "//evil.example/api",
    "/other",
    "javascript:alert(1)",
    "https://user:pass@api.fibio.in/api",
    "http://api.fibio.in/api",
    "https://api.fibio.in/api?secret=1",
  ])
    assert.throws(() => validatePublicApiUrl(url, true));
  assert.throws(() => validatePublicApiUrl("", true));
});

test("build environments enforce deployed testing and production conventions", () => {
  for (const APP_ENV of ["testing", "production"])
    assert.equal(loadBuildEnvironment({ APP_ENV, NODE_ENV: "production" }).appEnv, APP_ENV);
  assert.throws(() =>
    loadBuildEnvironment({ RAILWAY_PROJECT_ID: "fixture", NODE_ENV: "production" })
  );
  assert.throws(() => loadBuildEnvironment({ APP_ENV: "testing", NODE_ENV: "development" }));
  assert.throws(() => loadBuildEnvironment({ APP_ENV: "invalid" }));
});
