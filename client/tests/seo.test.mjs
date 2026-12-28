import assert from "node:assert/strict";
import test from "node:test";
import { breadcrumbJsonLd, cleanText, productJsonLd } from "../src/lib/seo.js";
import { paginationPath, readCatalogQuery } from "../src/lib/storefrontQuery.js";

const product = {
  _id: "group-id",
  name: "Stacking Mug",
  slug: "stacking-mug",
  description: "<p>Dishwasher safe &amp; stackable.</p>",
  images: [{ url: "/mug.webp" }],
  variants: [
    {
      _id: "blue",
      sku: "MUG-BLUE",
      price: 199,
      salePrice: 149,
      stock: 3,
      options: [{ name: "Color", value: "Blue" }],
    },
    {
      _id: "green",
      sku: "MUG-GREEN",
      price: 229,
      stock: 0,
      options: [{ name: "Color", value: "Green" }],
    },
  ],
};

test("marks up the actual SKU, price, stock and selectable URL for each variant", () => {
  const data = productJsonLd(product, null);
  assert.equal(data["@type"], "ProductGroup");
  assert.equal(data.productGroupID, product._id);
  assert.deepEqual(data.variesBy, ["https://schema.org/color"]);
  assert.deepEqual(
    data.hasVariant.map(({ offers }) => offers.price),
    [149, 229]
  );
  assert.deepEqual(
    data.hasVariant.map(({ sku }) => sku),
    ["MUG-BLUE", "MUG-GREEN"]
  );
  assert.equal(data.hasVariant[1].offers.availability, "https://schema.org/OutOfStock");
  assert.match(data.hasVariant[1].offers.url, /\/product\/stacking-mug\?variant=green$/);
  assert.equal(data.hasVariant[0].offers.priceCurrency, "INR");
  assert.ok(!("mpn" in data.hasVariant[0]));
  assert.ok(!("brand" in data));
  assert.ok(!("aggregateRating" in data));
});

test("leaves offers absent when the catalog has no price and emits only public reviews", () => {
  const data = productJsonLd(
    { ...product, variants: [] },
    {
      summary: { totalReviews: 2, averageRating: 4.5 },
      reviews: [
        { customerName: "Casey Reviewer", rating: 5 },
        { customerName: "Customer", rating: 4 },
      ],
    }
  );
  assert.equal(data["@type"], "Product");
  assert.ok(!("offers" in data));
  assert.equal(data.aggregateRating.reviewCount, 2);
  assert.deepEqual(
    data.review.map(({ author }) => author.name),
    ["Casey Reviewer"]
  );
});

test("builds stable pagination URLs and distinguishes tracking parameters from filters", () => {
  assert.equal(paginationPath("/category/homeware", 1), "/category/homeware");
  assert.equal(paginationPath("/category/homeware", 2), "/category/homeware?page=2");
  assert.equal(readCatalogQuery({ page: "2", utm_source: "newsletter" }).filtered, false);
  assert.equal(readCatalogQuery({ maxPrice: "199", sort: "featured" }).filtered, true);
  for (const page of ["01", "-1", "0", "1001", ["1", "2"]]) {
    assert.equal(readCatalogQuery({ page }).validPage, false);
  }
});

test("derives readable metadata and builds absolute breadcrumb destinations", () => {
  assert.equal(
    cleanText("<h2>Stoneware</h2><p>Blue &amp; Green&nbsp;&#8377;</p>"),
    "Stoneware Blue & Green ₹"
  );
  const data = breadcrumbJsonLd([
    { label: "Home", href: "/" },
    { label: "Homeware", href: "/category/homeware" },
  ]);
  assert.deepEqual(
    data.itemListElement.map(({ position, item }) => [position, new URL(item).pathname]),
    [
      [1, "/"],
      [2, "/category/homeware"],
    ]
  );
});
