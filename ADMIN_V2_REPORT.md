# Fibio Admin Dashboard V2

## Scope and baseline

The root branch starts at PR #34, commit `198c9fb`. The root, client and server remotes were fetched. The standalone repositories already contained catalog-upgrade changes on their own branches. Delivery commits belong to the root repository.

The baseline used the shipping Playwright fixture, a disposable loopback MongoDB replica set, mock services and a separate Next.js build directory. The attachment contained the implementation brief. No screenshot files or repository `AGENTS.md` were present.

## Workflow audit and implementation

| Area                  | Initial observation                                                                                                                                                         | Implementation                                                                                                                                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Products              | Selection required entering a mode. The header and toolbar repeated bulk controls. Search only matched titles.                                                              | Desktop table, compact mobile grid, persisted view preference, selectable columns, URL-backed search, sort and filter controls, removable chips, thumbnail fallbacks and row menus.                                                                                                          |
| Bulk operations       | Page selection compared array lengths and could misrepresent a selection spanning pages. Destructive endpoints cascaded to variants without checking historical references. | Selection freezes explicit IDs, supports shift ranges and exclusions, and resets when the filter scope changes. The server validates IDs and rejects changed membership or protected deletion. Category, brand, policy, status, featured and selected export actions use the same selection. |
| Inventory             | Product cards did not take operators to a stock adjustment.                                                                                                                 | A single-variant product links directly to the adjustment drawer. Variable products open inventory with a product search. Stock edits continue through the ledger.                                                                                                                           |
| Categories and brands | Counts were absent, invalid image URLs displayed broken images, and the backend category parent check covered only immediate self-parenting.                                | Grouped database counts, filtered product links, name sorting, search, status controls, compact thumbnails and direct parent/child information. Category creation supports a preselected parent. Brand rows link to a prefilled new product.                                                 |
| Banners               | Hero and budget editing forms occupied the page even when reviewing display order.                                                                                          | Bounded image previews, destination summaries, collapsible editing, drag reordering with move buttons, and server-side destination validation. The stored slide order controls storefront rendering. The schema has one image per slide.                                                     |
| Product editor        | The unified editor showed raw HTML in a plain textarea and counted markup as description text.                                                                              | Lazy Tiptap authoring, visible formatting controls, sanitized paste, publication checks on visible text, storefront preview and plain-text SEO. Existing variant galleries and shipping overrides stay in the unified editor.                                                                |
| CSV                   | Export wrote only the first product and variant image. The guide described imports as updates.                                                                              | Separate ordered gallery columns, a blank template and worked example, row diagnostics, downloadable issue report and streamed export. Imports create drafts and existing SKUs are flagged.                                                                                                  |
| Request traffic       | The admin shell mounted the complete orders hook solely for its badge, including list fetches and polling. Category and brand fetches could overlap.                        | The shell requests order statistics only. Simultaneous statistics requests share the pending request. Catalog fetches abort on scope changes and category and brand thunks suppress redundant basic requests.                                                                                |

The implementation sequence was to establish the baseline, fix selection and data integrity, update the entity-management screens, add authoring and interchange support, then verify the shared workflows and capture the same views again.

### Shared components

`ImageThumbnail` supplies the catalog, brand and category fallback when an image is missing or fails to load. `BannerDestination` handles both free-form links and product/category lookup in hero slides and the bottom banner. The Products page uses `CatalogProductRow`, `ProductFilterSheet` and `ProductPaginationBar` alongside the existing confirmation and menu components. The unified product editor lazy-loads `DescriptionEditor`.

### Click counts

Archiving one visible page takes three desktop interactions: select the header checkbox, choose **Archive**, and confirm. The previous interface required entering selection mode before selecting the page and applying an action. Its bulk status path had no confirmation. Across pages, **Select all matching** takes a snapshot of IDs. Individual deselections remove IDs from that snapshot.

### API and database behavior

- `GET /api/products` accepts the catalog filters, sort and paging parameters. `selection=ids` returns matching IDs. Price ordering uses the minimum effective price across active variants. Stock ordering sums their stock. A low-stock product has at least one active variant with positive stock below its own or the configured default threshold. Out-of-stock means the total is zero. Brand count links use the same definitions.
- `POST /api/products/:id/duplicate` creates a draft, generates product and variant identities and new SKUs, clears barcodes and starts stock at zero. Orders and movements are never copied.
- Bulk updates validate references and publication requirements inside a transaction. Permanent deletion checks order and inventory dependencies. For a populated category or brand, use the direct count link, select the products, assign a replacement, then remove the empty entity. Move child categories separately.
- `GET /api/categories?counts=1` and `GET /api/brands?counts=1` add management counts. Default list responses remain available to pickers. Direct counts use only assignments to that category. The inclusive count links to a category-tree filter covering descendants. Child count indicates immediate children.
- `POST /api/products/export` accepts an explicit selection. The existing GET endpoint exports the catalog. Product and variant lookups use MongoDB collections and the export cursor respects HTTP backpressure.
- The product schema adds indexes for brand/status and stable creation-time ordering. Index creation in a deployed environment depends on its existing Mongoose index configuration.

## CSV field compatibility

The downloadable example includes a simple pencil, a two-colour wireless mouse with separate galleries and inherited shipping, and jeans in two sizes with different packed measurements. Each product has a parent row containing its title. Every variant row repeats the handle. A comma-separated list inside a quoted cell remains a single cell.

| Model field                              | Owner             | CSV column                                                         | Required and validation                                                 | Import / export and blank behavior                                                                         |
| ---------------------------------------- | ----------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| name                                     | Product           | Title                                                              | Required on parent row                                                  | Both. Later rows can omit it.                                                                              |
| slug                                     | Product           | URL handle                                                         | Required for grouping                                                   | Both. Valid handles are retained where available. Slugs are unique.                                        |
| description                              | Product           | Description                                                        | Optional, sanitized HTML, up to 500 visible words                       | Both. Blank description is valid for a draft.                                                              |
| category, brand                          | Product           | Product category, Vendor                                           | Required for CSV creation                                               | Both. Category path uses `>`. Missing categories and brands may be created.                                |
| optionTypes, options                     | Product / variant | Option1–4 name/value                                               | Optional pairs, both cells required for each attribute                  | Both. Simple products have no option values.                                                               |
| sku, barcode                             | Variant           | SKU, Barcode                                                       | SKU required and unique. Barcode optional                               | Both. SKUs normalize to uppercase. Duplicate SKUs cannot update existing records.                          |
| price, salePrice, costPrice              | Variant           | MRP, Selling price, Cost price                                     | MRP required, nonnegative amounts, sale at most MRP                     | Both. Blank optional prices stay unset. Legacy price aliases remain accepted.                              |
| stock                                    | Variant           | Inventory quantity                                                 | Nonnegative integer                                                     | Export current stock. Import as opening stock on a new variant through the ledger. Blank defaults to zero. |
| lowStockThreshold                        | Variant           | Low-stock threshold                                                | Optional nonnegative integer                                            | Both. Blank uses the configured operational threshold.                                                     |
| minPurchaseQuantity, maxPurchaseQuantity | Variant           | Minimum quantity, Maximum quantity                                 | Optional positive integers, maximum at least minimum                    | Both. Blank leaves catalog defaults in effect.                                                             |
| hsnCode, gstRate                         | Variant           | HSN code, GST rate (%)                                             | Optional 4–8 digit code and percentage from 0 to 100                    | Both. Blank leaves tax metadata unset.                                                                     |
| isActive                                 | Variant           | Variant active                                                     | Optional boolean                                                        | Both. Defaults active.                                                                                     |
| shippingDefaults.weight                  | Product           | Shared packed weight, Shared weight unit                           | Optional positive weight and supported unit                             | Both. Default input unit is grams.                                                                         |
| shippingDefaults.dimensionsCm            | Product           | Shared length/width/height (cm)                                    | Optional complete positive triple                                       | Both. Default for all variants.                                                                            |
| weight, dimensionsCm                     | Variant           | Packed weight, Packed weight unit, Packed length/width/height (cm) | Optional weight or complete dimensions                                  | Both. Blank preserves inheritance. Export writes only stored overrides.                                    |
| paymentPolicy, shippingPolicy            | Product           | Payment policy, Shipping policy                                    | Optional catalog enums                                                  | Both. Effective defaults are all payment methods and standard shipping.                                    |
| keyFeatures, productDimensions           | Product           | Key features, Product dimensions                                   | Optional text                                                           | Both. Descriptive product dimensions are separate from packed dimensions.                                  |
| images                                   | Product           | Product gallery, Product Image URL                                 | Optional ordered JSON array of HTTPS URLs, or one legacy URL            | Both. First URL is primary. The array takes precedence over the single-image cell.                         |
| images                                   | Variant           | Variant gallery, Variant Image URL                                 | Optional ordered JSON array of up to four HTTPS URLs, or one legacy URL | Both. Each variant owns its array. Blank does not copy product photos.                                     |
| seo                                      | Product           | SEO Title, SEO Description, SEO Keywords                           | Optional text, comma-separated keywords                                 | Both. Blank metadata uses storefront fallbacks.                                                            |
| status                                   | Product           | Catalog status                                                     | Informational on import                                                 | Export actual status. Every imported product starts as draft.                                              |
| featured                                 | Product           | Featured                                                           | Optional boolean                                                        | Both. Defaults false.                                                                                      |
| IDs, timestamps, history, upload IDs     | System            | —                                                                  | Generated or provider-managed                                           | Import creates new identities and records opening stock. Exported galleries represent public URLs.         |

In a spreadsheet cell, enter a gallery as `["https://images.example.com/front.jpg","https://images.example.com/back.jpg"]`. CSV writers double the internal quotes when serializing that cell. Formula-like strings receive a leading apostrophe on export. Import retains the apostrophe. Re-importing the same stock into an existing SKU is rejected. The isolated round-trip test uses a fresh catalog for the second import.

## Logging

The existing `LOG_LEVEL` setting controls severity. Development uses readable request lines and terminal method colours. Tests and deployment profiles use JSON. Request IDs come from the server and are returned in `X-Request-ID`. HTTP errors and slow requests remain visible. Successful preflights are identified using the request method, preflight header and CORS response header. A middleware-completed 204 alone does not identify a preflight. Health checks and repeated successful polling are quieter. The logger uses route patterns, omits request bodies, and redacts sensitive fields. Operational events and persistent activity records have separate sinks.

## Visual and network evidence

The [before archive](admin-v2-evidence/before.zip) and [after archive](admin-v2-evidence/after.zip) each contain 80 PNGs across ten routes, four viewport widths and two themes.

| Desktop view | Before                                                      | After                                                     |
| ------------ | ----------------------------------------------------------- | --------------------------------------------------------- |
| Products     | [Before](admin-v2-evidence/before-products-dark-1366.png)   | [After](admin-v2-evidence/after-products-dark-1366.png)   |
| Categories   | [Before](admin-v2-evidence/before-categories-dark-1366.png) | [After](admin-v2-evidence/after-categories-dark-1366.png) |
| Banners      | [Before](admin-v2-evidence/before-banners-dark-1366.png)    | [After](admin-v2-evidence/after-banners-dark-1366.png)    |

The fixture counted browser requests with an `/api/` path between navigation and network idle. These are single development-mode observations on the same local fixture. Hard navigation includes authentication and shell requests.

| Route               | Before | After |
| ------------------- | -----: | ----: |
| /admin/dashboard    |     17 |    13 |
| /admin/products     |     19 |    13 |
| /admin/products/new |     21 |    11 |
| /admin/inventory    |     18 |    12 |
| /admin/categories   |     13 |     9 |
| /admin/brands       |     13 |     9 |
| /admin/banners      |     13 |    11 |
| /admin/orders       |     13 |     9 |
| /admin/users        |     14 |    10 |
| /admin/csv-import   |     11 |     9 |

The admin route tree exposes team-user administration at `/admin/users`. It has no dedicated customer directory, reports page or admin settings page. The users capture records the fixture admin's access level. Order, shipping, notification and inventory workflows retain their existing business rules.

## Verification and remaining limits

| Local check                              | Result                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Backend Jest                             | 495 passed across 33 suites                                                                                |
| Frontend unit tests                      | 22 passed                                                                                                  |
| Product API regression                   | 11 passed, including protected deletion, archive previews, stale confirmation and large-catalog pagination |
| Changed-file checks                      | Client and server ESLint and changed-file Prettier checks passed                                           |
| Authentication and storefront Playwright | 5 passed, including mobile cart-button alignment at four widths                                            |
| Shipping, catalog and admin Playwright   | 22 passed, including all four admin regressions                                                            |
| Production frontend build                | Passed with testing configuration and placeholder public URLs                                              |

The separate `pnpm test:catalog` command stopped in its first stage with 70 of 72 tests passing. The 1,000-product test timed out and one variant-creation request returned HTTP 500. Both cases passed in the full 495-test backend run and in a subsequent focused rerun of both affected suites (17 of 17 passed). The full shipping browser suite also exercised the catalog browser scenarios independently.

Bulk archive and deletion preview the frozen IDs before confirmation. Archive excludes products already archived and rejects a concurrent change that would invalidate the confirmed count. Protected deletion reports a conflict before opening the confirmation dialog. Bulk operations show pending status while a request runs. Progress is request-level, without a percentage per record. The snapshot travels as explicit IDs and remains subject to the HTTP body-size limit.

The 1,000-product fixture has 2,000 active variants. Fetching the third page of a stock-filtered, price-sorted result took 534 ms in one local HTTP test. The request measurements above cover local navigation. Production database latency and browser bundle transfer remain unmeasured. The screenshot checks cover Chromium and assert horizontal overflow on the five redesigned catalog pages. Keyboard and assistive-technology walkthroughs beyond the automated cases remain in the checklist below.

## Manual acceptance checklist

- Review light and dark themes at 390, 768, 1366 and 1920 pixels. Tab through the toolbar, dialog, drawer, column controls, row menu and banner reordering.
- Combine brand, stock and price filters, navigate to another page and reload. Select matching products, deselect a row on a later page, and confirm the count before archiving.
- Open category and brand count links. Move a product, return to the management page and verify the new counts. Verify missing and broken thumbnails show initials.
- Duplicate a product with variants. Check its draft status, distinct SKU values, empty stock history and independent galleries.
- Format and paste a description, reload it, and preview the storefront. Try publishing with an empty formatted paragraph.
- Download the example, preview it, import into an isolated database, export and compare both gallery order and blank variant overrides. Exercise rollback before and after later inventory activity.
- Reorder two banner slides with the keyboard and by dragging, save and reload, and verify the storefront order and inactive state.

## Suggested review grouping

Review catalog and bulk integrity first, entity management and banner changes second, description authoring and CSV interoperability third, and logging, evidence and test infrastructure last. All implementation and verification here target local fixtures.
