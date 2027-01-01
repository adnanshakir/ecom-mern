# Fibio Admin V2 cleanup report

The audit starts at `1b5a3ff` on `feat/returns-replacements`. The working branch is `refactor/admin-audit-cleanup`. The [admin inventory](./ADMIN_AUDIT.md) maps the browser routes and the related APIs, permissions, services, models and tests.

## Fixes

- Catalog filter writes now start from the live query string. The search and sort selections survive rapid changes and reload. The shared change also applies to the Users list.
- Users list requests cancel on filter change and unmount. Responses for cancelled requests no longer overwrite the active list. When a deletion or filter leaves the current page empty, the Users and Products lists use the server's page count to navigate to the last available page.
- Restricted Notifications screens and links to the roles permitted by the API. Staff dashboards skip the protected import history request and omit the import control.
- Bound the API clients to the Redux store React actually commits. In development Strict Mode, the previous render-time binding could use the discarded store and issue requests without the session token after a hard navigation.
- Moved the theme provider to the shared admin layout so login and the authenticated workspace share theme initialization. Added navigation labels and current-page semantics. The order invoice uses the existing shell landmark.
- Updated the two notification previews to use Next Image. Arbitrary stored image URLs continue to load directly in the browser, and the existing fallback behavior is retained.
- Applied the existing sensitive-value redaction to new activity descriptions and to legacy descriptions returned by the dashboard. User update and deletion events identify the account by name and its recorded ID. Historical documents remain in place.

## Removed files

All paths in this table are relative to `client/src`. Reference tracing included the filesystem entry points, explicit imports, dynamic imports, exports, tests and fixture callers. Old UI names elsewhere in historical release material describe past implementations.

| Removed path                                          | Reason                                                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `components/admin/dashboard/ActivityLog.jsx`          | Unmounted activity display. `ActivityCard` is the live dashboard widget.                                            |
| `components/admin/dashboard/ActivityBadges.jsx`       | Used only by the removed activity display.                                                                          |
| `components/admin/dashboard/LowStockList.jsx`         | Unmounted list. `LowStockCard` and the inventory workspace are live.                                                |
| `components/admin/dashboard/StatCard.jsx`             | Unmounted KPI implementation. Live Dashboard uses `KpiCard`.                                                        |
| `components/admin/products/CreateProductDialog.jsx`   | Superseded by the routed `ProductEditor`.                                                                           |
| `components/admin/products/ProductDetailsFields.jsx`  | Used by the old create dialog. Details live in `ProductEditorFields`.                                               |
| `components/admin/products/ProductView.jsx`           | Unmounted detail view. Preview and navigation are in the live catalog/editor.                                       |
| `components/admin/products/ProductCard.jsx`           | Orphaned admin grid card. The live catalog owns its responsive rows and cards.                                      |
| `components/admin/products/ProductBulkActionsBar.jsx` | Orphaned toolbar. The current catalog owns filtered selection and bulk actions.                                     |
| `components/admin/products/ProductTableToolbar.jsx`   | Orphaned toolbar. The current catalog owns filters and column preferences.                                          |
| `hooks/admin/useCreateProduct.js`                     | Used only by the old create dialog.                                                                                 |
| `hooks/admin/useEditProduct.js`                       | Superseded by `ProductEditor` and `useProduct`.                                                                     |
| `hooks/admin/useProductVariants.js`                   | Superseded by the editor's composite product and variant flow.                                                      |
| `hooks/admin/useInventoryMovements.js`                | Unused. `InventorySheet` owns the live movement view.                                                               |
| `hooks/admin/useProductPicker.js`                     | Unused. Live banner and notification pickers have their own entry points.                                           |
| `lib/productSanitizers.js`                            | Used only by removed form hooks. The unified editor and backend catalog validation retain their own existing rules. |
| `services/admin/variants.js`                          | Used only by the removed variant hook. Express variant endpoints still serve supported API callers.                 |

No package dependencies were removed. The Express mounts, migration entry points, webhooks, jobs and persisted order and payment fields retain their existing contracts.

## API and performance

- Admin V2 opts in to `GET /api/dashboard/stats?lowStockPreview=1`. The database returns up to five projected variants ordered by ascending stock, with a stable tie-break and a full count. The default endpoint still returns the existing low-stock array. With 300 matching variants, the integration test measured 40,581 bytes for the full response and 860 bytes for the preview, a 97.9% reduction. The test also verified that inactive inventory is excluded.
- On a staff dashboard, the protected import-history request goes from one request per initial load to zero. That count follows from the previous unconditional effect and the new browser assertion. The dashboard still displays permitted statistics and activity.
- Tracked client source files go from 289 to 272. The repository goes from 575 to 561 tracked files, including the two audit documents and one new browser spec.

## Verification

| Check                                              | Result                                                                                                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full backend Jest, default timeout                 | 510 passed, 1 timed out across 35 suites. The storefront sitemap cursor case hit Jest's default five-second budget while browser work was running.                                                                                                |
| Full backend Jest, prior release timeout           | 512 passed across 35 suites. The subsequent activity redaction change was verified in the focused run below.                                                                                                                                      |
| Focused backend dashboard and users Jest           | 15 passed, including new and legacy activity redaction and the low-stock preview.                                                                                                                                                                 |
| Frontend unit tests                                | 26 passed.                                                                                                                                                                                                                                        |
| Local authentication Playwright                    | 5 passed.                                                                                                                                                                                                                                         |
| Full isolated shipping Playwright, first run       | 30 passed, 2 failed. Catalog, catalog admin workflows and post-delivery returns passed. The all-routes check detected bootstrap errors and a theme script warning. The COD checkout smoke did not select its controlled radio on the first click. |
| Admin navigation and pagination intermediate rerun | Role restrictions and pagination passed. A hard navigation still exposed transient API 401s, which led to the Redux provider fix.                                                                                                                 |
| Full isolated shipping Playwright, final rerun     | 33 passed, including admin, catalog, returns and COD checkout. The all-routes check passed at all four viewport widths in both themes.                                                                                                            |
| Production-style Next build                        | Passed with testing profile and placeholder HTTPS URLs. Backend has no build script.                                                                                                                                                              |
| Repository ESLint                                  | Passed. Both notification image warnings were resolved. Server lint passed again after the activity redaction change.                                                                                                                             |
| Prettier and Git whitespace                        | Passed.                                                                                                                                                                                                                                           |

## Remaining limits

- The route-level browser matrix covers registered pages, two themes and widths of 390, 768, 1366 and 1920. It checks representative empty states and role restrictions. Keyboard and focus coverage comes from selected existing workflows. Exhaustive keyboard, empty state, and long-data combinations for every screen are outside the current automated coverage.
- The preview regression measures response size and row counts. Query execution plans, latency and render profiling across the full app have not been collected against a production-scale distribution. No database indexes or migrations were introduced.
- Current production activation constraints for post-delivery returns remain documented in `RETURNS_EXCHANGES.md`. The browser checks use local mock providers and disposable replica sets.
