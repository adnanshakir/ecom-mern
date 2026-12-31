import { test } from "node:test";
import assert from "node:assert/strict";
import { combinationKey, generateCombinations, priceMetrics } from "../src/lib/catalogEditor.mjs";
import { getVariantIndex } from "../src/lib/productVariants.mjs";

test("generates bounded combinations with order-insensitive normalized identities", () => {
  const { combinations } = generateCombinations([
    { name: "Size", values: "S, M" },
    { name: "Colour", values: "Red, Blue" },
  ]);
  assert.equal(combinations.length, 4);
  assert.equal(
    combinationKey(combinations[0]),
    combinationKey([
      { name: "colour", value: "red" },
      { name: "size", value: "s" },
    ])
  );
  assert.throws(() => generateCombinations([{ name: "Size", values: "S,s" }]), /unique/);
  const values = Array.from({ length: 11 }, (_, index) => index).join(",");
  assert.throws(
    () =>
      generateCombinations([
        { name: "A", values },
        { name: "B", values },
      ]),
    /100/
  );
});

test("calculates gross profit in paise before display", () => {
  assert.deepEqual(priceMetrics("100", "75", "30"), { discount: 25, profit: 45, margin: 60 });
  assert.equal(priceMetrics("1.01", "1.00", "0.99").profit, 0.01);
});

test("keeps legacy combinations selectable without matching missing or inactive rows", () => {
  const legacy = { _id: "legacy", options: [{ name: "COLOR", value: "Grey" }] };
  const blue = {
    _id: "blue",
    options: [
      { name: "Color", value: "Blue" },
      { name: "Size", value: "M" },
    ],
  };
  const inactive = {
    _id: "inactive",
    isActive: false,
    options: [
      { name: "Colour", value: "Grey" },
      { name: "Size", value: "M" },
    ],
  };
  const index = getVariantIndex(
    [legacy, blue, inactive],
    [
      { name: "Colour", values: ["Grey", "Blue"] },
      { name: "Unused attribute", values: ["Legacy setting"] },
      { name: "Size", values: ["M"] },
    ]
  );
  assert.deepEqual(
    index.groups.map(({ key }) => key),
    ["color", "size"]
  );
  assert.equal(index.find({ color: "Grey" }).variant, legacy);
  assert.equal(index.find({ color: "Blue", size: "M" }).variant, blue);
  assert.equal(index.find({ color: "Grey", size: "M" }), undefined);
  assert.equal(index.find({ color: "Blue" }), undefined);
});
