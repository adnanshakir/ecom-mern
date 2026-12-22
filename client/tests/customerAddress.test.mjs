import test from "node:test";
import assert from "node:assert/strict";
import { addressDraft, mobileDigits, validateAddress } from "../src/lib/customerAddress.mjs";
import { detailSeparator, formatDiscount, formatPrice } from "../src/lib/formatCurrency.js";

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
  assert.deepEqual(validateAddress(valid).errors, {});
  assert.equal(validateAddress(valid).address.line1, "Suite #2 / West");
  for (const postalCode of ["012345", "1234567", "123.45", "+12345"])
    assert.ok(validateAddress({ ...valid, postalCode }).errors.postalCode);
});

test("formats INR amounts, discounts, and visible separators", () => {
  assert.equal(formatPrice(123456.5), "\u20b91,23,456.5");
  assert.equal(formatDiscount(150), "\u2212\u20b9150");
  assert.equal(["Home", "110006"].join(detailSeparator), "Home \u00b7 110006");
});
