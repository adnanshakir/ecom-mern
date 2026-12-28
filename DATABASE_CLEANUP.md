# Approved dummy storefront reset

The owner explicitly classified all existing storefront customer and transaction data as dummy development data and approved execution on **ecom-mern**. The reset completed on 2026-12-28. Railway variables, deployment settings and DNS were not changed. No provider operation was invoked.

## Backup and concurrency protection

- A full BSON-preserving EJSON gzip backup, checksum, validator recovery journal and execution result are retained only in ignored `.private-backups/`. The archive is `storefront-1798458071867.ejson.gz`; it is not part of Git or the PR.
- The archive checksum and canonical round trip passed. It was then actually restored into an isolated local MongoDB, with TTL disabled, and all documents, indexes and effective collection options matched before deletion.
- Temporary strict validators rejected ordinary inserts/updates. Transactional writes locked every existing document, including preserved catalog/admin rows, so concurrent changes/deletes could not alter them during the critical transaction. Snapshot drift aborts the reset. The isolated concurrency test exercised insert, update and delete attempts.
- Deletion and inventory-reference archival used raw MongoDB operations in one snapshot/majority transaction. Original validation policies were restored and independently checked afterward. No collections or indexes were dropped.

## Results

Deleted **259** dummy documents. All known customer and financial/fulfillment collections are empty, including previously orphaned rows. All 14 identified customer Better Auth rate-limit rows were cleared; admin rate limiting uses a separate implementation.

All **474 inventory movements** remain. Ten live order references were replaced with non-reference `historicalOrderId` text. Quantities, prices, stock, ledger arithmetic, timestamps and unrelated history were preserved; no stock restoration or accounting/provider workflow was triggered.

An independent post-reset audit found zero customer identities, sessions, profiles, carts, wishlists, reviews, orders, shipments or customer reference orphans. All collection names, index definitions, effective validation policies and preserved documents matched the original snapshot plus the explicitly reviewed inventory-reference patch.

## Before and after counts

| Collection            | Before | After | Indexes before / after |
| --------------------- | -----: | ----: | ---------------------: |
| activitylogs          |    134 |   134 |                  1 / 1 |
| banners               |      5 |     5 |                  2 / 2 |
| brands                |     31 |    31 |                  3 / 3 |
| carts                 |     27 |     0 |                  2 / 2 |
| categories            |     41 |    41 |                  4 / 4 |
| customerAccount       |      0 |     0 |                  2 / 2 |
| customerSession       |     82 |     0 |                  3 / 3 |
| customerSmsLimits     |      0 |     0 |                  2 / 2 |
| customerUser          |     25 |     0 |                  4 / 4 |
| customerVerification  |      0 |     0 |                  4 / 4 |
| customerprofiles      |     23 |     0 |                  2 / 2 |
| customerrefreshtokens |      0 |     0 |                  3 / 3 |
| customers             |      0 |     0 |                  2 / 2 |
| devicetokens          |      5 |     0 |                  3 / 3 |
| importjobs            |     18 |    18 |                  1 / 1 |
| inventorymovements    |    474 |   474 |                  1 / 1 |
| ndrs                  |      0 |     0 |                  4 / 4 |
| notificationlogs      |      3 |     0 |                  4 / 4 |
| notifications         |     49 |    49 |                  4 / 4 |
| notificationtemplates |     20 |    20 |                  2 / 2 |
| orders                |     44 |     0 |                10 / 10 |
| products              |    277 |   277 |                  4 / 4 |
| productvariants       |    422 |   422 |                  4 / 4 |
| rateLimit             |     14 |     0 |                  2 / 2 |
| refreshtokens         |     32 |    32 |                  4 / 4 |
| remittanceaudits      |      0 |     0 |                  2 / 2 |
| remittancedays        |      0 |     0 |                  2 / 2 |
| remittances           |      0 |     0 |                  4 / 4 |
| reviewimages          |      0 |     0 |                  2 / 2 |
| reviews               |      4 |     0 |                  4 / 4 |
| shipments             |      5 |     0 |                  6 / 6 |
| users                 |      3 |     3 |                  2 / 2 |
| wishlists             |     27 |     0 |                  2 / 2 |

Admin accounts remain **3**, with **32** admin refresh-token records preserved at execution. Earlier audits showed more refresh rows; expired records were removed by the existing MongoDB TTL index before this reset snapshot. None was deleted by this reset.

## Admin and application verification

- Existing retained admin account/session data successfully passed the actual authentication middleware in a read-only check against the cleaned database. An invalid JWT was rejected. No admin login/refresh state was created, changed or invalidated by this check.
- Full admin account/password hashes, refresh tokens, catalog data and stock matched the backup snapshot; only approved dummy inventory references changed.
- Backend regression result: **33 suites / 461 tests passed**. Final cleanup-focused rerun: **7 tests passed**.
- Frontend tests: **20 passed**.
- Targeted backend and changed frontend ESLint: passed.
- Next production build with APP_ENV=testing and NODE_ENV=production: passed.
- Full-repository pre-existing lint/format debt remains outside the changed scope; see the PR validation notes.

## Reusable commands

```sh
pnpm db:storefront:audit
pnpm db:storefront:reset --dry-run --include-dummy-transactions
# Only with explicit target/data approval:
pnpm db:storefront:reset --execute --include-dummy-transactions --confirm-database=<exact-database-name> --maintenance-confirmed
```

The approved run used `--confirm-database=ecom-mern`. Future executions still require a matching backup, successful restore drill, an active write fence and unambiguous collection ownership. Unknown populated collections and admin-like data in a customer namespace still block cleanup. Shared collections are filtered rather than blanket deleted. A repeat preview after this reset selected zero records.

See [ENVIRONMENT.md](ENVIRONMENT.md) for complete Railway migration requirements, provider-mode safeguards, exact variable actions and six frontend/backend templates.
