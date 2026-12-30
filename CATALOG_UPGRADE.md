# Fibio catalog and inventory upgrade

The [endpoint and functionality audit](ECOMMERCE_AUDIT.md) records the Express mounts, access rules, validation, consumers, test coverage and operating gaps. Implementation uses the root repository, which tracks both applications. The standalone client and server Git repositories retain their own remotes, branches and history.

## Catalog data and editing

`Product` keeps its existing identity, slug, category, brand, content and images. It adds shared packed measurements, payment and shipping policies, and a canonical URL lock once published. A draft can exist before pricing is entered. The simple editor creates one sellable variant when it has pricing. Publication requires a title, description, category, brand and a sellable variant. Existing active products remain accessible. The editor flags incomplete packed measurements, and carrier-mode rating requires complete measurements.

`ProductVariant` keeps `price` as MRP and `salePrice` as the optional effective selling price. Checkout calculates totals in integer paise. Optional cost price is admin-only. The editor derives discount and estimated gross profit and margin from product prices, before fees and overhead. GST rate is optional catalog and order-line metadata. The upgrade leaves the existing tax calculation and invoice totals intact. It assigns no GST rates and adds no tax to customer prices. HSN remains optional and is snapshotted when present.

New SKUs use uppercase trimmed text. Generated SKUs use the variant ID and check for a collision before writing. The existing SKU unique index protects concurrent writes after normalization. The readiness report checks legacy SKUs case-insensitively without modifying them. The editor preserves variant IDs, existing SKUs and inventory history, and marks retired combinations inactive. It limits combination generation to 100 rows and supports up to four attributes. New variants can have opening stock. Existing variants use the inventory adjustment action.

## Inventory

The inventory overview queries variant stock with server pagination and filters by SKU, product, category, brand, stock and inactivity. Exports can include the currently selected rows or matching inventory. The stock update time comes from the last recorded movement. The adjustment drawer supports receipts, increases, decreases, damage, sellable returns, physical counts and other corrections. Existing variant stock has one ledger. The server validates integers and resulting stock, writes stock and movement together, and uses a request ID to replay an adjustment safely. An absolute correction requires the stock value the operator saw when opening the drawer. The history view shows recorded previous and resulting stock and offers per-variant reconciliation. A discrepancy is reported without being repaired.

| Stock path                                | Ledger treatment                                                                                                                              |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Product, variant and CSV creation         | Initial movement in the same transaction as catalog creation                                                                                  |
| Existing product and variant editing      | Existing stock is excluded from the write payload                                                                                             |
| Manual adjustment                         | Transactional movement with operator identity, reason and optional reference                                                                  |
| COD confirmation and Razorpay capture     | Existing order-state gates and atomic debit with a sale movement                                                                              |
| Cancellation before shipment              | Existing stock-restored gate and transaction with matching return movements                                                                   |
| Refund and RTO                            | A payment refund does not change warehouse stock. An inspected sellable RTO receipt records stock restored through the existing receipt gate. |
| CSV rollback                              | Reverses opening stock and archives untouched imported records. Later activity blocks rollback.                                               |
| Delivered customer return and replacement | No existing self-service return or replacement workflow to enforce per-product eligibility                                                    |

## iThink Logistics Domestic v3 compatibility

The rate endpoint has a 10 kg ceiling and a 1,000 cm maximum for each axis. Fibio requires positive packed dimensions for carrier rating and enforces the 40 product-line booking limit. The app converts grams, kilograms, pounds and ounces to kilograms internally. For multi-item orders it aligns the longer footprint edges and stacks packed heights while summing weight. This produces a conservative single-box envelope for rigid items. It does not choose cartons, nest products or split shipments. Box padding is configured separately. Mock quotes can use sample values for missing measurements, and the parcel records when that happens. [iThink Get Rate](https://docs.ithinklogistics.com/doc-get-rate/3)

| Provider data                                                       | Requirement and Fibio handling                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order reference, date and total                                     | Required. Sent from the order snapshot with a booking reference.                                                                                                                                                                                                                    |
| Recipient name, street, postal code, city, state, country and phone | Required addressing for the domestic booking. Fibio maps the normalized India address and supplies billing fields for the same address. Secondary address lines, email and alternate phone are optional.                                                                            |
| Product name, quantity and unit price                               | Required. Sent from order lines, with the already-discounted selling price as unit price.                                                                                                                                                                                           |
| Product SKU, HSN, GST percentage and image URL                      | Optional in the provider contract. Fibio sends available snapshot data. GST is supplied only when configured.                                                                                                                                                                       |
| Product and shipment discounts                                      | Optional. The product's existing discount is reflected in its selling price. Fibio sends the existing order-level `discount` separately. Sending the list-to-sale gap again could double count it; staging must confirm the provider's discount semantics before adding that field. |
| Parcel dimensions and weight                                        | Required in Add Order. The rate field explicitly uses kg. The booking `weight` table does not specify a unit and the v3 example uses `400.00`. The adapter retains its existing booking unit pending confirmation of the expected unit in staging.                                  |
| Payment mode and COD amount                                         | Payment mode is optional in the Add Order table and defaults to COD. Fibio always selects COD or Prepaid explicitly. The COD amount is the customer order total for COD and zero for prepaid.                                                                                       |
| Shipping charges and total                                          | Shipping charges are optional and reflect the amount charged to the customer. The original carrier quote is retained in the shipment record and order quote.                                                                                                                        |
| Pickup and return address                                           | Both are documented as required IDs. Fibio validates configuration and uses its approved pickup warehouse for the rate origin.                                                                                                                                                      |
| Invoice                                                             | Domestic Add Order does not document a mandatory invoice number field. The existing invoice retrieval and Fibio invoice display remain available. Statutory GST invoice treatment and provider invoice reconciliation need business review.                                         |
| Carrier and service                                                 | Current adapter uses the returned courier and service. Confirm staging accepts the returned carrier identifiers for booking and verifies their service types, weight units and actual COD charge breakdown.                                                                         |

Source: [iThink Domestic Add Order](https://docs.ithinklogistics.com/doc-add-order/3).

## Catalog readiness snapshot

The read-only script scanned the workspace's configured catalog on December 29, 2026. Product readiness requires at least one active variant and complete valid packed measurements and SKU for every active variant. Counts for weight, dimensions, SKU, HSN and GST are variant counts. Tax fields are optional and do not affect readiness.

| Metric                                              | Count |
| --------------------------------------------------- | ----: |
| Products                                            |   278 |
| Variants                                            |   423 |
| Missing packed weight                               |     1 |
| Missing packed dimensions                           |   422 |
| Invalid measurements                                |     0 |
| Missing SKU                                         |     0 |
| Duplicate normalized SKUs                           |     0 |
| Missing optional HSN                                |   423 |
| Missing optional GST rate                           |   423 |
| Products with catalog data ready for carrier rating |     1 |
| Products requiring manual correction                |   277 |

`pnpm catalog:readiness <new-output-file.json>` produces the summary and per-product details with collection creation and indexing disabled. The admin report is also available through `GET /api/products/shipping-readiness`. A ready row still depends on destination serviceability and the carrier accepting the full order parcel.

## Checkout and CSV

Existing products default to all available payments and standard shipping. A prepaid-only item removes COD. A COD-only item removes prepaid. When both restrictions apply, the cart lists the affected products and checkout cannot proceed. Server pricing and create-order handlers use current product policy, pincode serviceability and configured gateway availability. Pending prepaid retries recheck eligibility. Captured payments continue through the existing reconciliation and fulfilment logic. The existing ₹1 exemption remains scoped to its original test customer, test item and mock shipping conditions.

Every item must have free shipping before Fibio waives the freight component for a single shipment. Mixed-policy carts pay standard carrier charges. Free prepaid shipments still require an eligible carrier quote. For COD, Fibio retains the COD component when the carrier quote provides it separately. If the provider returns only one combined COD amount, Fibio keeps that amount until it can reliably separate the components. The raw carrier quote survives the waiver and remains available for fulfilment and reconciliation.

CSV preview is create-only. It detects normalized duplicate SKUs, invalid prices and quantities, invalid supplied measurements and missing shipping fields. Confirmation revalidates the data and records stock through the ledger. The downloadable template uses explicit MRP and selling prices. Existing Shopify-style headers retain their current price mapping. Imported products start as drafts, and existing catalog updates belong in the product editor or bulk product controls. Exports include current stock, status and tax metadata for operator review. Product gallery and Variant gallery preserve ordered image URLs as JSON arrays. The legacy single-image columns contain the primary URL. Spreadsheet protection adds an apostrophe before text starting with =, +, - or @ after whitespace. Re-import preserves this apostrophe. Archive rollback protects later catalog and inventory work and retains uploaded files.

## Data compatibility and rollout

Schema changes are additive. There is no data backfill or destructive migration. Deployment should allow the additive inventory indexes to build. The readiness snapshot is a starting point for manual catalog correction. Keep the iThink staging gate in place until its booking unit and COD rate breakdown are confirmed. Re-test with provider-provisioned staging credentials when available.

## Visual verification

Playwright used isolated MongoDB and fixture products with stubbed media and payment transport. The previous product editor was captured before changes. The current screens were captured after the browser assertions passed.

| Screen                  | 390 px                                                                                                              | 768 px                                                   | 1366 px                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------- |
| Previous product editor | [390](artifacts/catalog/catalog-before-390.png)                                                                     | [768](artifacts/catalog/catalog-before-768.png)          | [1366](artifacts/catalog/catalog-before-1366.png)          |
| Unified editor, dark    | [390](artifacts/catalog/catalog-editor-dark-390.png)                                                                | [768](artifacts/catalog/catalog-editor-dark-768.png)     | [1366](artifacts/catalog/catalog-editor-dark-1366.png)     |
| Unified editor, light   | [390](artifacts/catalog/catalog-editor-light-390.png)                                                               | [768](artifacts/catalog/catalog-editor-light-768.png)    | [1366](artifacts/catalog/catalog-editor-light-1366.png)    |
| Inventory, dark         | [390](artifacts/catalog/catalog-inventory-dark-390.png)                                                             | [768](artifacts/catalog/catalog-inventory-dark-768.png)  | [1366](artifacts/catalog/catalog-inventory-dark-1366.png)  |
| Inventory, light        | [390](artifacts/catalog/catalog-inventory-light-390.png)                                                            | [768](artifacts/catalog/catalog-inventory-light-768.png) | [1366](artifacts/catalog/catalog-inventory-light-1366.png) |
| Adjustment and history  | [Adjustment](artifacts/catalog/catalog-adjustment-390.png) · [History](artifacts/catalog/catalog-movements-390.png) |                                                          |                                                            |

## Review branches

The work is committed locally. The review branches stack as `feat/catalog-readiness`, `feat/catalog-checkout-csv`, `feat/catalog-product-editor` and `feat/catalog-inventory-upgrade`. Checkout and CSV precede the editor so payment and shipping controls have server enforcement when they appear in the UI. The user chose to keep the commits local, so there are no public pull requests.

## Verification commands

- `pnpm test:products` covers product, variant, catalog and CSV API regressions.
- `pnpm test:inventory` covers stock operations and checkout, payment, cancellation and RTO inventory regressions.
- `pnpm test:catalog` also runs the shipping adapter, frontend unit tests and catalog Playwright cases.
- Full backend verification used `pnpm --dir server test --silent --testTimeout=30000` and passed 485 tests across 33 suites. The higher command-line test timeout gives the disposable MongoDB fixtures time to start on this workstation.
- A final targeted run passed 53 inventory, CSV and shipping adapter tests, including the explicit MRP CSV export/import round trip and the carrier parcel limits.
- `pnpm --dir client test` passed 22 tests. Local `pnpm test:auth` passed all 5 Playwright cases. The production client build and an isolated Express production `/health` check passed.
- Both catalog Playwright cases passed at 390, 768 and 1366 px with dark and light captures. Existing shipping browser scenarios passed with the isolated carrier and payment stubs.
- Changed-file ESLint, Prettier and Git whitespace checks passed.

## Manual verification checklist

1. In an isolated environment, sign in as an admin. Open Products and create a simple draft with only a title. Confirm that its public URL is unavailable.
2. Add description, category, brand, pricing, opening stock and shared packed dimensions. Upload two fixture images, reorder them and publish. Confirm the primary image, public selling price, SKU and stock history.
3. Create a product with Size and Colour. Generate combinations and apply bulk pricing. Save it, remove an option and generate again. Verify matching variant IDs and stock survived and retired combinations became inactive.
4. Change the title on a published product. Verify its public URL and sitemap URL remain stable. Archive it and verify that the public product page stops resolving.
5. Open inventory at 390, 768 and 1366 px in both themes. Search for a SKU, filter low and out-of-stock variants, export selected rows and open the adjustment drawer using the keyboard. Check focus, validation and Escape dismissal.
6. Receive stock, record damage and correct a physical count. In a second tab, try committing a stale count and check for a conflict. Confirm the movement actor, reference, quantity and timestamp. Compare actual and ledger stock.
7. In a fixture cart, check prepaid-only, COD-only, incompatible mixed payments, free shipping, mixed shipping and a variant without measurements. Check the address with fixture pincodes `400001` (COD and prepaid), `888888` (prepaid only) and `999999` (unserviceable). Inspect the saved shipping and carrier amounts and verify ineligible orders are rejected by the API.
8. Download the CSV template. Preview a valid batch and a batch with duplicate SKUs, invalid prices and missing packed dimensions. Confirm valid drafts. Roll back untouched imports and check the ledger. Adjust an imported SKU and confirm rollback is blocked.
9. With isolated providers, confirm COD and capture prepaid orders. Cancel before fulfilment and inspect an RTO return. Check each sale or restoration appears once in the stock history, even after a retry.
10. When staging is available, validate rates and a booked test shipment using known carton measurements. Confirm iThink booking-weight units, permitted courier codes, invoice mapping and the COD rate breakdown before enabling production shipping.
