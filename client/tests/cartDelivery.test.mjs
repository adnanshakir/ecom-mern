import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryAddress, deliveryKey, watchDeliveryQuote } from "../src/lib/cartDelivery.mjs";

test("uses the effective valid saved address and invalidates quotes on cart, method or address changes", () => {
  const address = { _id: "a", country: "India", postalCode: "400001", isDefault: true };
  const state = {
    customerAuth: {
      status: "authenticated",
      user: { id: "owner", addresses: [address, { ...address, _id: "b", isDefault: false }] },
    },
    cart: { items: [{}], revision: 1, paymentMethod: "prepaid" },
  };
  assert.equal(deliveryAddress(state)._id, "a");
  const keys = [deliveryKey(state)];
  state.cart.deliveryAddressId = "b";
  keys.push(deliveryKey(state));
  state.customerAuth.user.addresses[1].line2 = "Flat 2";
  keys.push(deliveryKey(state));
  state.cart.paymentMethod = "cod";
  keys.push(deliveryKey(state));
  state.cart.revision++;
  keys.push(deliveryKey(state));
  assert.equal(new Set(keys).size, 5);
  state.customerAuth.status = "unauthenticated";
  assert.equal(deliveryKey(state), "");
  state.customerAuth.status = "authenticated";
  state.cart.items = [];
  assert.equal(deliveryKey(state), "");
  state.cart.items = [{}];
  state.customerAuth.user.addresses = [];
  assert.equal(deliveryKey(state), "");
});
test("debounces mutations and drops stale in-flight results after an address change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const values = [],
    requests = [];
  const start = () =>
    watchDeliveryQuote({
      request: (signal) => new Promise((resolve) => requests.push({ resolve, signal })),
      receive: (quote) => values.push(quote),
      refresh: () => {},
    });
  const cancelFirst = start();
  cancelFirst();
  t.mock.timers.tick(250);
  assert.equal(requests.length, 0);
  const cancelOld = start();
  t.mock.timers.tick(250);
  cancelOld();
  const cancelLatest = start();
  t.mock.timers.tick(250);
  requests[1].resolve({ data: { data: { options: [{ chargePaise: 0 }] } } });
  await Promise.resolve();
  requests[0].resolve({ data: { data: { options: [{ chargePaise: 8500 }] } } });
  await Promise.resolve();
  assert.equal(requests[0].signal.aborted, true);
  assert.deepEqual(values, [{ chargePaise: 0 }]);
  cancelLatest();
});
test("surfaces an unavailable rate and requests a fresh quote at expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const values = [];
  let refreshes = 0;
  const stop = watchDeliveryQuote({
    request: async () => {
      throw new Error("offline");
    },
    receive: (quote) => values.push(quote),
    refresh: () => refreshes++,
  });
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.deepEqual(values, [{ error: "Could not calculate delivery" }]);
  t.mock.timers.tick(300000);
  assert.equal(refreshes, 1);
  stop();
});

test("reuses an unchanged unexpired quote and refreshes at expiry", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const request = t.mock.fn();
  const refresh = t.mock.fn();
  const stop = watchDeliveryQuote({
    request,
    receive: t.mock.fn(),
    refresh,
    cachedExpiresAt: 2000,
  });
  t.mock.timers.tick(999);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 1);
  stop();
});
