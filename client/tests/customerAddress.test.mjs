import test from "node:test";
import assert from "node:assert/strict";
import {
  addressDraft,
  mobileDigits,
  numericAddressInput,
  validateAddress,
} from "../src/lib/customerAddress.mjs";
import { addressStates } from "../../server/src/utils/indianStates.js";
import { detailSeparator, formatDiscount, formatPrice } from "../src/lib/formatCurrency.js";

test("normalizes legacy domestic country aliases in editable drafts", () => {
  assert.equal(addressDraft({}, { country: " india " }).country, "India");
  assert.equal(addressDraft({}, { country: "IN" }).country, "IN");
  assert.equal(addressDraft({}, { country: "India" }).country, "India");
  assert.equal(addressDraft({}, { country: "__proto__" }).country, "__proto__");
});

test("prefills verified account details only for a new recipient", () => {
  const user = { name: "Account Holder", phoneNumber: "+919876543210" };
  assert.equal(addressDraft(user).phone, "9876543210");
  assert.equal(
    addressDraft(user, { fullName: "Recipient", phone: "+918765432100" }).phone,
    "8765432100"
  );
  assert.equal(addressDraft(user, { fullName: "Recipient" }).phone, "");
});

test("validates mobile and pincode without accepting truncated invalid input", () => {
  assert.equal(mobileDigits("+91 98765-43210"), "9876543210");
  for (const value of ["98765432100", "987654321x", "98765.43210", "0123456789"])
    assert.equal(mobileDigits(value), "");
  const valid = {
    fullName: "ज़ोया सेन",
    phone: "9876543210",
    type: "work",
    postalCode: "999999",
    line1: " Suite #2 / West ",
    city: "New Delhi",
    state: "Delhi",
  };
  assert.deepEqual(validateAddress(valid, addressStates).errors, {});
  assert.equal(validateAddress(valid, addressStates).address.line1, "Suite #2 / West");
  for (const postalCode of ["012345", "1234567", "123.45", "+12345"])
    assert.ok(validateAddress({ ...valid, postalCode }, addressStates).errors.postalCode);
  for (const [field, value] of [
    ["fullName", "..."],
    ["fullName", "O'Neill 3"],
    ["fullName", "😊"],
    ["city", "New 26723892"],
    ["state", "geoi%$#%"],
    ["line1", "/ -- #"],
    ["line1", "Market\nRoad"],
  ])
    assert.ok(validateAddress({ ...valid, [field]: value }, addressStates).errors[field]);
  assert.equal(
    validateAddress({ ...valid, state: " Pondicherry " }, addressStates).address.state,
    "Puducherry"
  );
  assert.equal(numericAddressInput("phone", "+91 98765-43210"), "9876543210");
  assert.equal(numericAddressInput("phone", "+91 98765-432100"), null);
  assert.equal(numericAddressInput("phone", "987654321a"), null);
  assert.equal(numericAddressInput("postalCode", "999999"), "999999");
  assert.equal(numericAddressInput("postalCode", "1234567"), null);
  assert.equal(numericAddressInput("postalCode", "123.45"), null);
});

test("formats INR amounts, discounts, and visible separators", () => {
  assert.equal(formatPrice(123456.5), "\u20b91,23,456.5");
  assert.equal(formatDiscount(150), "\u2212\u20b9150");
  assert.equal(["Home", "110006"].join(detailSeparator), "Home \u00b7 110006");
});
