# Fibio environment and authentication operations

This change prepares environment and authentication testing and provides CLI-only customer cleanup. An explicitly approved dummy-data reset was completed on 2026-12-28; see DATABASE_CLEANUP.md for aggregate results. It does not enable live payments, book shipments, deploy services or change DNS. Keep the existing Railway secrets and explicit provider modes when migrating.

## Configuration

The backend reads deployment variables through `server/src/config/env.js`. Local development loads `server/.env`; deployed processes and automated tests do not load that file. Zod validates environment selection, booleans and bounded integers; provider configuration validates credentials, modes, URLs and cookie policy before startup completes. Missing `APP_ENV` fails on Railway or a production Node process. Railway cannot run the development profile.

`server/src/config/index.js` is the public entry point. Existing imports from `config.js` remain compatible. Edit the readable profiles in `development.js`, `testing.js` and `production.js` for ordinary behaviour. Shipping-specific operational defaults remain in `config/shipping.js`, and the existing atomic OTP policy remains in `services/sms/phoneOtpLimits.js`. Credentials always stay in environment variables. Configuration is a startup snapshot outside test fixtures; restart after changing variables. Tests can vary their injected configuration without changing deployed behaviour.

| Behaviour                       | Development                                                                                              | Testing                         | Production                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------- |
| APP_ENV                         | development                                                                                              | testing                         | production                         |
| NODE_ENV                        | development                                                                                              | production                      | production                         |
| SMS default                     | mock                                                                                                     | MSG91                           | MSG91                              |
| Payment default                 | mock/unavailable                                                                                         | Razorpay test                   | mock/unavailable                   |
| Shipping default                | mock                                                                                                     | mock; explicitly select staging | mock; explicitly select production |
| Cookies                         | HTTP localhost compatible, Lax                                                                           | Secure, HttpOnly, Lax           | Secure, HttpOnly, Lax              |
| Logging                         | debug, sanitized                                                                                         | debug, sanitized                | info/warn/error, sanitized         |
| Auth IP requests per 15 minutes | 20 sends / 60 verifies                                                                                   | 10 sends / 30 verifies          | 10 sends / 30 verifies             |
| Phone protection                | 60-second resend cooldown, 5 sends/hour, 25 verification requests/hour, 5 code attempts, 5-minute expiry | same                            | same                               |
| Sessions                        | 7 days, refresh after 1 day, database backed                                                             | same                            | same                               |

`APP_ENV=testing` is a deployed environment and sends real SMS. `NODE_ENV=test`, Jest and Node's test-runner context identify automated tests separately. Jest injects isolated secrets, mock shipping and payment fixtures, disables automatic schedulers, and denies HTTP unless a test explicitly mocks the transport. MSG91 auth tests must inject a stub transport. The browser smoke uses an isolated MongoDB replica set and an injected SMS stub.

`RAZORPAY_MODE=mock` disables the existing gateway with a 503 response; it does not fabricate payments. `test` uses test credentials if supplied; without keys the gateway stays unavailable. `live` requires `APP_ENV=production`, a matching `rzp_live_` key pair and a webhook secret. Merely changing APP_ENV never selects live. Keep the existing explicit `RAZORPAY_MODE` during migration; do not replace it with an inferred value.

`SHIPPING_MODE` remains an independent activation control: `mock`, `staging`, or `production`. Real modes require the existing iThink credentials and positive pickup/return address IDs. Production shipping additionally requires the production application environment. Staging is opt-in even in testing. Existing sync, rebooking, reconciliation and remittance switches are retained. Development mock-control HTTP routes are unavailable in testing and production. No logistics business behaviour was added.

## Logging

`config/logger.js` emits JSON with timestamp, severity, event and a locally generated correlation ID. Express returns `X-Request-ID` and exposes it to configured credentialed origins. Logs contain route patterns, method, status and duration, never query strings or request bodies. Production records operational startup, warnings, auth failures and unexpected errors; successful access and auth lifecycle details are debug events. `LOG_LEVEL` can explicitly select debug/info/warn/error/silent, although silent is not recommended operationally.

Auth events distinguish request receipt, invalid input, phone and IP limits, provider initiation, provider acceptance/rejection, invalid/expired/exhausted verification, code consumption, sessions and profiles. Provider acceptance is not delivery confirmation. No delivery-confirmed event is emitted because there is no delivery receipt integration. MSG91's response status and sanitized provider error category are retained without its body or URL. Provider request IDs have a distinct `providerRequestId` field.

Nested errors and fields are redacted for credentials, tokens, cookies, authorization, OTPs, phone numbers, email addresses and URLs. Real OTPs and email OTPs are never logged. `SMS_MOCK_LOG_OTP=true` is allowed only with mock SMS in explicitly local development, with local frontend and backend origins. `LOG_DEVELOPMENT_OTP` remains a local account-email capability flag for compatibility; it no longer prints email codes. Testing/production reject development flags and master OTP activation.

## Cookies, CORS and the domain migration

Frontend Axios and Better Auth requests include credentials. Better Auth retains origin/CSRF checks; Express permits only exact configured `FRONTEND_URL` and `TRUSTED_ORIGINS` origins. No wildcard credentialed origins or broad localhost exceptions are enabled. Both admin refresh cookies and customer session cookies use the same configurable policy: HttpOnly, host-only, path `/`, Secure on deployments and SameSite=Lax by default. Backend replica-set validation applies to testing as well as production.

`https://fibio.in` and a Railway-generated backend domain are cross-site. Lax cookies will not support that cross-site fetch arrangement. `COOKIE_SAME_SITE=none` is an explicit temporary compatibility option on HTTPS, but browser third-party-cookie blocking can still prevent persistence. It is not a reliable final architecture. SameSite=None also affects admin refresh cookies, so test both authentication systems.

Recommended: `https://api.fibio.in`, which is same-site with the storefront while preserving the existing independent Express service. Cookies can remain host-only to the API; there is no need to widen Domain to `.fibio.in`. Configure `NEXT_PUBLIC_API_URL=https://api.fibio.in/api`, `BETTER_AUTH_URL=https://api.fibio.in`, frontend/trusted origins using the actual storefront origins, and `COOKIE_SAME_SITE=lax`. Add `www.fibio.in` only if it actually serves the app; prefer redirecting it to the canonical host.

Manual Railway/DNS steps, based on [Railway's domain documentation](https://docs.railway.com/networking/domains):

1. Backend service → Settings → Networking → Public Networking → Custom Domain → `api.fibio.in`; select the backend target port.
2. Copy the exact CNAME target and TXT ownership-verification record shown by Railway. In your DNS provider, create those records exactly as supplied. Do not invent a target or copy another service's Railway hostname.
3. Wait until Railway validates ownership and issues the HTTPS certificate. Check `https://api.fibio.in/health` before changing application URLs.
4. Use the backend secret values already in Railway. Update the API origin, CORS/trusted origins and cookie policy together. Rebuild the frontend with its new public API URL, then test customer and admin sessions.
5. Keep the old domain available during rollback. If restricting access around Railway's proxy is confirmed, set `TRUST_PROXY_HOPS=1` only after verifying the actual proxy topology and forwarded IP behaviour. The secure-cookie decision does not depend on trusting client-supplied HTTPS headers.

An alternative is the existing same-origin Next rewrite: set `NEXT_PUBLIC_API_URL=/api` and `SERVER_API_URL=https://<backend-origin>` on the frontend, and set `BETTER_AUTH_URL=https://fibio.in` on the backend because this is the public auth origin. Keep the backend CORS list explicit and verify Set-Cookie forwarding and logout through the rewrite. Server-side catalog requests use SERVER_API_URL directly. A reverse proxy must overwrite the client IP header correctly; never trust arbitrary forwarded headers from directly reachable clients.

Browser cookie policy can override SameSite choices; see [MDN cookie guidance](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies). The MSG91 adapter retains the documented [SendOTP API](https://docs.msg91.com/en/otp/sendotp): POST `/api/v5/otp`, authkey header, approved OTP template, international mobile number, the Better Auth-generated six-digit code and a five-minute expiry. Approval, DLT/sender mapping, balance and actual SMS delivery require manual verification in the provider dashboard.

## Frontend builds and local setup

Frontend configuration is split into browser-safe `publicEnvironment.mjs`, server-only named settings in `serverEnvironment.mjs`, and build validation in `buildEnvironment.mjs`. Only named NEXT_PUBLIC variables are browser configuration. No backend configuration object or secret is imported by the frontend. Next's standard NODE_ENV controls Redux devtools and library optimizations.

NEXT_PUBLIC_API_URL and NEXT_PUBLIC_SITE_URL are embedded during Next builds; changing them at runtime does not repair an existing bundle. SERVER_API_URL is server-only and also participates in the rewrite generated at build time. Rebuild after changing any routing origin. APP_ENV=testing disables indexing even though NODE_ENV=production. The canonical fallback is Fibio's domain, replacing the old Vercel preview fallback.

1. Install the existing pinned pnpm version and dependencies: `pnpm install`, `pnpm --dir server install`, `pnpm --dir client install`.
2. Copy the appropriate `.env.example` templates below to local ignored `.env`/`.env.local` files, and supply independent random auth secrets, MongoDB replica-set URI and ImageKit credentials. Do not copy Railway production credentials into test fixtures.
3. Run `pnpm --dir server dev` and `pnpm --dir client dev`. Localhost origins must match the configured ports exactly. Remove obsolete master-OTP variables; there is no bypass.
4. For a production-style local build, use APP_ENV=testing with HTTPS origins and NODE_ENV=production. `next build` is a production build, so APP_ENV=development is intentionally rejected for that build.

The six copyable templates are in [six environment templates](#six-environment-templates). All credentials are placeholders. Testing templates use separate `testing.fibio.in` / `api-testing.fibio.in` example domains that you must configure first. Do not copy production database credentials into the testing environment. Existing deployments must retain their explicit provider modes and sync flags instead of blindly replacing them with template defaults.

## Database audit and cleanup

Run from the repository root:

```sh
pnpm db:storefront:audit
pnpm db:storefront:reset --dry-run
```

These commands connect directly with MongoClient, never call application startup, never start schedulers, never create model indexes and never delete documents. They report actual collection names, counts, ownership predicates, hashed document references, preserved counts, actual index definitions and financial/identity warnings. Mongoose collection names are obtained from the actual model definitions; Better Auth collection names match its explicit adapter configuration. `rateLimit` and admin-managed notifications are shared/preserved collections, not blanket deletion targets. Empty legacy `customers` and `customerrefreshtokens` collections are preserved; nonempty unknown legacy collections block reset. Addresses are embedded in profiles. Review summaries are computed from reviews rather than cached in products. Remote ImageKit files are preserved.

The previously audited database was **ecom-mern** on MongoDB Atlas. The owner subsequently confirmed all storefront and transactional records were dummy development data and explicitly approved their removal. The reset deleted 259 documents, archived 10 inventory order references and preserved all current stock, all 474 inventory movements, admin data, catalog, admin-managed content, collections and indexes. The backup was restored and checked in a local MongoDB instance before execution. See [DATABASE_CLEANUP.md](DATABASE_CLEANUP.md) for before/after counts and verification.

Default audit/reset scope remains conservative. `--include-dummy-transactions` is a separate, explicit scope that clears the audited dedicated storefront/financial namespaces, including approved orphan records. It filters shared rateLimit rows to known customer Better Auth paths and preserves other rows. Admin-looking records and unknown populated collections still block execution. Order-linked inventory movements retain quantities and timestamps; only the live order reference is replaced with archival text `historicalOrderId`. This does not restore stock or call refunds, shipping cancellations, SMS, push or remote image deletion APIs.

For any future reset, get database-specific approval and review the new preview. The dummy-transaction scope must only be used when that data classification is explicitly confirmed. Stop writers where possible and use the database-local write fence before execution:

```sh
pnpm db:storefront:reset --execute --include-dummy-transactions --confirm-database=<exact-database-name> --maintenance-confirmed
```

The CLI rejects missing target confirmation, missing explicit maintenance acknowledgement, blockers and conflicting options. It writes a full canonical EJSON gzip backup including BSON types, collection options and indexes to ignored `.private-backups/`, writes a SHA-256 checksum, reads and verifies the archive, and rechecks the database fingerprint. Files contain sensitive data; keep them on encrypted restricted storage and apply your retention policy. No backup data is checked in. The dummy-transaction scope additionally performs a real restore drill in an isolated local MongoDB with TTL processing disabled. This requires the existing mongodb-memory-server development dependency and a local MongoDB binary; failure aborts before deletion. Databases over 100,000 documents per collection or with views/special collections require a separately reviewed streaming backup workflow.

Deletion is an allowlisted `_id in audited owner IDs` operation in a snapshot/majority MongoDB transaction. Standalone MongoDB has no destructive fallback. The transaction checks every preserved document and index against the backup snapshot, then a new audit verifies cleanup. Concurrent changes abort execution. The script installs strict temporary collection validators to reject ordinary inserts/updates, then takes transactional write locks on every existing document to serialize concurrent updates/deletes. The cleanup alone bypasses document validation for its raw driver writes. Snapshot drift aborts deletion. This is database-scoped and does not change Railway settings. Privileged operators explicitly bypassing validation and concurrent DDL are outside the maintenance guarantee; do not run those operations concurrently. A private recovery journal is written before validator changes; original effective validation policies are restored even if cleanup aborts. Explicit default validator metadata is normalized when comparing equivalent policies. No collection or database is dropped. If a process is interrupted while policies are fenced, recover only with the matching private journal:

```sh
pnpm db:storefront:reset --restore-write-fence=<private-journal.json> --confirm-database=<exact-database-name>
```

Recovery checks the target and the installed fence before restoring original policies. TTL expiry or index changes between preview and execution require a new preview.

Restore only into a fresh EMPTY recovery database, using a separate URI and exact target confirmation:

```sh
# Set STOREFRONT_RESTORE_MONGO_URI privately first, then:
pnpm --dir server exec node src/scripts/restoreStorefrontBackup.js <backup.ejson.gz> <exact-empty-target-name>
```

Restore verifies the checksum, recreates collections/options, inserts original BSON documents, recreates indexes and verifies restored documents. The automated safety test performs a real restore against a separate isolated test database, then verifies original admin/catalog/inventory documents and indexes after reset and repeat execution. A production recovery drill remains an operator task. Never restore over a running live database.

DISABLE_SCHEDULER retains its existing notification-scheduler scope. It does not stop the independently controlled shipping/reconciliation jobs or the existing review-image cleanup timer. For database maintenance, stop all service processes/workers; setting this flag alone is insufficient. Automated test-runner startup suppresses all automatic worker launch. Startup logs list each worker's effective state.

## Ordered Railway migration and rollback

1. Export your current Railway variable configuration to your private secret manager and record current deployment IDs. Keep BETTER_AUTH_SECRET, JWT_SECRET, MONGO_URI, provider credentials and all explicit provider-mode/sync settings unchanged. Changing auth secrets invalidates sessions; this migration does not require rotation.
2. Prepare the backend custom domain and certificate, or choose and verify the same-origin proxy arrangement. Do not change public API URLs before DNS/HTTPS is ready.
3. First add APP_ENV=testing or production to the matching service, ensure NODE_ENV=production, and keep the current RAZORPAY_MODE and SHIPPING_MODE explicitly set. Supply required MSG91 credentials, valid public HTTPS origins, ImageKit credentials, and distinct strong auth secrets. Use a separate testing database and provider keys.
4. Set SMS_PROVIDER=msg91 (or omit it after validating the profile default), SMS_MOCK_LOG_OTP=false, LOG_DEVELOPMENT_OTP=false and ENABLE_PUSH_STUB=false. Remove ALLOW_MASTER_OTP/MASTER_OTP_CODE. Use DISABLE_SCHEDULER=true during controlled Phase 1 testing if that matches the reviewed operational plan; do not casually disable an existing fulfillment reconciliation process on a live store.
5. Deploy the reviewed backend change manually. Confirm health, sanitized startup summary, selected environment, SMS provider, unchanged payment/shipping modes, expected proxy/IP behaviour and database index validation. No real SMS is needed for health validation.
6. Set frontend APP_ENV, NEXT_PUBLIC_API_URL, NEXT_PUBLIC_SITE_URL and SERVER_API_URL if using the proxy; rebuild and manually deploy. Never put backend secrets in the frontend service or NEXT_PUBLIC variables.
7. Perform the manual authentication checklist in this guide on Railway. Only after reviewing those results remove optional overrides that duplicate configuration defaults. Keep financially consequential activation flags explicit. Leave Railway-managed variables alone.
8. Re-enable existing schedulers only as a separately reviewed operational step; verify no jobs were unintentionally switched on by environment defaults.

Rollback: restore the previous deployment IDs and saved variable values together; rebuild the frontend with its previous embedded public URLs. Restore the prior cookie policy if rolling back the domain arrangement, and verify admin/customer logout/login again. Preserve both auth secrets and the database. This change does not mutate customer records or remove indexes during deployment. Any later approved data reset needs its own recovery plan and verified backup; code rollback cannot undo deletion.

## Railway variable migration inventory

The table below inventories code usage and the locally available variable names. Railway's live variable store was not connected, so its current values, secret quality, target-port settings and actual proxy topology still need manual comparison. Required/provider-specific status is in the purpose column. CONFIG DEFAULT means an optional override can be removed only after confirming the corresponding profile default is desired; it is not an instruction to remove an operational switch blindly.

| Variable                              | Service               | Current purpose                                                                           | Action          | Development                                  | Testing                                         | Production                                                                   |
| ------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------- | --------------- | -------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- |
| APP_ENV                               | Both                  | Required on deployment; application profile                                               | ADD             | development                                  | testing                                         | production                                                                   |
| NODE_ENV                              | Both                  | Standard library mode; derived if backend omits it                                        | KEEP            | development                                  | production                                      | production                                                                   |
| PORT                                  | Both                  | Optional locally; Railway-assigned runtime listening port                                 | RAILWAY MANAGED | 5000 API / 3000 web                          | Railway value                                   | Railway value                                                                |
| BETTER_AUTH_SECRET                    | Backend               | Required; customer session signing                                                        | KEEP            | independent local secret                     | retain testing secret                           | RETAIN EXISTING SECRET                                                       |
| JWT_SECRET                            | Backend               | Required; independent admin JWT authentication                                            | KEEP            | independent local secret                     | retain testing secret                           | RETAIN EXISTING SECRET                                                       |
| MONGO_URI                             | Backend               | Required; MongoDB replica-set URI                                                         | KEEP            | local replica set                            | separate testing database                       | RETAIN EXISTING URI                                                          |
| BETTER_AUTH_URL                       | Backend               | Required on deployment; public auth origin                                                | KEEP            | http://localhost:5000                        | https://api-testing.fibio.in                    | https://api.fibio.in (after DNS)                                             |
| FRONTEND_URL                          | Backend               | Required; exact storefront origin(s)                                                      | KEEP            | http://localhost:3000                        | https://testing.fibio.in                        | https://fibio.in                                                             |
| TRUSTED_ORIGINS                       | Backend               | Optional; extra exact credentialed origins                                                | OPTIONAL        | explicit local origins only                  | only actual HTTPS origins                       | only actual HTTPS origins                                                    |
| TRUST_PROXY_HOPS                      | Backend               | Optional; verified reverse-proxy topology                                                 | OPTIONAL        | 0                                            | 0 until topology verified                       | 0 until topology verified; usually 1 after review                            |
| COOKIE_SAME_SITE                      | Backend               | Optional explicit cookie-policy override                                                  | ADD             | lax                                          | lax with same-site API                          | lax; none only temporary cross-site compatibility                            |
| LOG_LEVEL                             | Backend               | Optional sanitized structured log threshold                                               | ADD             | debug                                        | debug                                           | info                                                                         |
| SMS_PROVIDER                          | Backend               | Provider-specific override; real SMS on deployments                                       | KEEP            | mock default                                 | msg91                                           | msg91                                                                        |
| SMS_MOCK_LOG_OTP                      | Backend               | Optional local mock-only inspection                                                       | OPTIONAL        | false; explicitly local opt-in               | false                                           | false                                                                        |
| LOG_DEVELOPMENT_OTP                   | Backend               | Optional legacy local account-email capability; no email code logs                        | OPTIONAL        | false                                        | false                                           | false                                                                        |
| MSG91_AUTH_KEY                        | Backend               | Provider-specific; required for MSG91                                                     | KEEP            | unused for mock                              | testing MSG91 credential                        | RETAIN EXISTING SECRET                                                       |
| MSG91_OTP_TEMPLATE_ID                 | Backend               | Provider-specific; approved SendOTP template required                                     | KEEP            | unused for mock                              | approved testing template                       | retain approved template                                                     |
| MSG91_TIMEOUT_MS                      | Backend               | Moved into config default; bounded override                                               | CONFIG DEFAULT  | 10000                                        | 10000                                           | 10000                                                                        |
| IMAGEKIT_PRIVATE_KEY                  | Backend               | Required; existing ImageKit uploads/reviews                                               | KEEP            | local provider value                         | testing provider value                          | retain existing provider value                                               |
| IMAGEKIT_PUBLIC_KEY                   | Backend               | Required; existing ImageKit uploads/reviews                                               | KEEP            | local provider value                         | testing provider value                          | retain existing provider value                                               |
| IMAGEKIT_URL_ENDPOINT                 | Backend               | Required; existing ImageKit uploads/reviews                                               | KEEP            | local provider value                         | testing provider value                          | retain existing provider value                                               |
| CSV_IMAGE_IMPORT_ORIGINS              | Backend               | Optional exact allowed CSV image-fetch origins                                            | OPTIONAL        | empty                                        | explicit HTTPS origins                          | retain reviewed allowlist                                                    |
| RAZORPAY_MODE                         | Backend               | Provider-specific explicit activation; never inferred live                                | KEEP            | mock default                                 | test default                                    | mock default for NEW setup; RETAIN current explicit mode                     |
| RAZORPAY_KEY_ID                       | Backend               | Provider-specific; matching credentials; webhook required for live                        | KEEP            | blank in mock                                | separate rzp_test credentials if enabled        | RETAIN existing credentials; no automatic activation                         |
| RAZORPAY_KEY_SECRET                   | Backend               | Provider-specific; matching credentials; webhook required for live                        | KEEP            | blank in mock                                | separate rzp_test credentials if enabled        | RETAIN existing credentials; no automatic activation                         |
| RAZORPAY_WEBHOOK_SECRET               | Backend               | Provider-specific; matching credentials; webhook required for live                        | KEEP            | blank in mock                                | separate rzp_test credentials if enabled        | RETAIN existing credentials; no automatic activation                         |
| RAZORPAY_TIMEOUT_MS                   | Backend               | Moved into config default; bounded override                                               | CONFIG DEFAULT  | 10000                                        | 10000                                           | 10000                                                                        |
| SHIPPING_MODE                         | Backend               | Provider-specific explicit activation control                                             | KEEP            | mock                                         | mock or explicit staging                        | RETAIN current explicit mode; never inferred production                      |
| ITHINK_ACCESS_TOKEN                   | Backend               | Provider-specific; required in nonmock mode; API access credential                        | KEEP            | unused in mock                               | staging value if enabled                        | retain existing value; required for explicit production mode                 |
| ITHINK_SECRET_KEY                     | Backend               | Provider-specific; required in nonmock mode; API secret credential                        | KEEP            | unused in mock                               | staging value if enabled                        | retain existing value; required for explicit production mode                 |
| ITHINK_PICKUP_ADDRESS_ID              | Backend               | Provider-specific; required in nonmock mode; positive pickup warehouse address ID         | OPTIONAL        | unused in mock                               | staging value if enabled                        | retain existing value; required for explicit production mode                 |
| ITHINK_RETURN_ADDRESS_ID              | Backend               | Provider-specific; required in nonmock mode; positive return warehouse address ID         | OPTIONAL        | unused in mock                               | staging value if enabled                        | retain existing value; required for explicit production mode                 |
| ITHINK_STORE_ID                       | Backend               | Obsolete; no application usage; not a warehouse address ID                                | REMOVE          | omit                                         | omit                                            | remove after reviewing any external variable references                      |
| ITHINK_STAGING_BASE_URL               | Backend               | Provider-specific fixed verified endpoint                                                 | CONFIG DEFAULT  | https://pre-alpha.ithinklogistics.com/api_v3 | https://pre-alpha.ithinklogistics.com/api_v3    | https://pre-alpha.ithinklogistics.com/api_v3                                 |
| ITHINK_PRODUCTION_BASE_URL            | Backend               | Provider-specific fixed verified endpoint                                                 | CONFIG DEFAULT  | https://my.ithinklogistics.com/api_v3        | https://my.ithinklogistics.com/api_v3           | https://my.ithinklogistics.com/api_v3                                        |
| ITHINK_TIMEOUT_MS                     | Backend               | Provider-specific bounded timeout                                                         | CONFIG DEFAULT  | 10000                                        | 10000                                           | 10000                                                                        |
| ITHINK_STAGING_REMITTANCE_DETAILS_URL | Backend               | Provider-specific optional verified staging endpoint                                      | OPTIONAL        | blank                                        | blank until provider approval                   | unused                                                                       |
| SHIPPING_FEE_PAISE                    | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 10000                                        | 10000                                           | retain current override until behaviour reviewed; default 10000              |
| LOW_STOCK_THRESHOLD                   | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 10                                           | 10                                              | retain current override until behaviour reviewed; default 10                 |
| SHIPPING_MOCK_COD_FEE_PAISE           | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 0                                            | 0                                               | retain current override until behaviour reviewed; default 0                  |
| SHIPPING_MOCK_EXTRA_KG_PAISE          | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 0                                            | 0                                               | retain current override until behaviour reviewed; default 0                  |
| SHIPPING_MOCK_EXPRESS_PREMIUM_PAISE   | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 0                                            | 0                                               | retain current override until behaviour reviewed; default 0                  |
| SHIPPING_BOX_PADDING_CM               | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 0                                            | 0                                               | retain current override until behaviour reviewed; default 0                  |
| SHIPPING_SYNC_INTERVAL_MINUTES        | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 30                                           | 30                                              | retain current override until behaviour reviewed; default 30                 |
| REMITTANCE_SYNC_INTERVAL_MINUTES      | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 360                                          | 360                                             | retain current override until behaviour reviewed; default 360                |
| REFUND_CLAIM_LEASE_MS                 | Backend               | Moved into configuration; optional bounded override                                       | CONFIG DEFAULT  | 120000                                       | 120000                                          | retain current override until behaviour reviewed; default 120000             |
| SHIPPING_SYNC_ENABLED                 | Backend               | Optional explicit background activation; operationally consequential                      | KEEP            | false                                        | false unless deliberately testing               | RETAIN existing explicit value; default false                                |
| CANCELLATION_RECONCILIATION_ENABLED   | Backend               | Optional explicit background activation; operationally consequential                      | KEEP            | false                                        | false unless deliberately testing               | RETAIN existing explicit value; default false                                |
| REMITTANCE_SYNC_ENABLED               | Backend               | Optional explicit background activation; operationally consequential                      | KEEP            | false                                        | false unless deliberately testing               | RETAIN existing explicit value; default false                                |
| SHIPPING_REBOOK_ENABLED               | Backend               | Optional explicit provider rebooking permission                                           | KEEP            | mock allows rebook                           | false unless explicitly enabled                 | RETAIN current value; default false                                          |
| DISABLE_SCHEDULER                     | Backend               | Optional existing notification scheduler gate; shipping keeps separate explicit switches  | KEEP            | false                                        | true for controlled Phase 1 tests               | RETAIN existing value; default false                                         |
| ENABLE_PUSH_STUB                      | Backend               | Optional local-only development push stub                                                 | OPTIONAL        | false                                        | false (true rejected)                           | false (true rejected)                                                        |
| FIREBASE_SERVICE_ACCOUNT_B64          | Backend               | Provider-specific optional Firebase account; never browser data                           | KEEP            | blank unless intentionally testing           | separate optional account                       | retain existing secret if push is used                                       |
| PUSH_ALLOWLIST_CUSTOMER_IDS           | Backend               | Optional notification audience restriction                                                | OPTIONAL        | empty                                        | reviewed test audience                          | RETAIN reviewed restriction                                                  |
| BOOTSTRAP_ADMIN_EMAIL                 | Backend CLI only      | Optional for explicit admin seed command; password/name/email required by seed validation | OPTIONAL        | set only when seeding                        | unset for web deployment                        | unset for web deployment; preserve existing admins                           |
| BOOTSTRAP_ADMIN_PASSWORD              | Backend CLI only      | Optional for explicit admin seed command; password/name/email required by seed validation | OPTIONAL        | set only when seeding                        | unset for web deployment                        | unset for web deployment; preserve existing admins                           |
| BOOTSTRAP_ADMIN_NAME                  | Backend CLI only      | Optional for explicit admin seed command; password/name/email required by seed validation | OPTIONAL        | set only when seeding                        | unset for web deployment                        | unset for web deployment; preserve existing admins                           |
| CUSTOMER_AUDIT_MONGO_URI              | Backend CLI only      | Optional existing identity-audit target override                                          | OPTIONAL        | optional audit URI                           | optional audit URI                              | private one-off audit URI                                                    |
| STOREFRONT_RESTORE_MONGO_URI          | Backend CLI only      | Optional new EMPTY recovery database URI                                                  | ADD             | recovery drill only                          | recovery drill only                             | never set to running live database                                           |
| ALLOW_MASTER_OTP                      | Backend               | Obsolete; no auth bypass; use SendOTP template ID instead of old SMS template             | REMOVE          | omit                                         | omit                                            | omit; ALLOW_MASTER_OTP=true rejects startup                                  |
| MASTER_OTP_CODE                       | Backend               | Obsolete; no auth bypass; use SendOTP template ID instead of old SMS template             | REMOVE          | omit                                         | omit                                            | omit; ALLOW_MASTER_OTP=true rejects startup                                  |
| MSG91_SMS_TEMPLATE_ID                 | Backend               | Obsolete; no auth bypass; use SendOTP template ID instead of old SMS template             | REMOVE          | omit                                         | omit                                            | omit; ALLOW_MASTER_OTP=true rejects startup                                  |
| NEXT_PUBLIC_API_URL                   | Frontend              | Required in production builds; embedded public API URL                                    | KEEP            | http://localhost:5000/api                    | https://api-testing.fibio.in/api                | https://api.fibio.in/api or /api proxy                                       |
| NEXT_PUBLIC_SITE_URL                  | Frontend              | Optional but recommended canonical public build origin                                    | ADD             | http://localhost:3000                        | https://testing.fibio.in                        | https://fibio.in                                                             |
| SERVER_API_URL                        | Frontend server/build | Required for /api proxy; optional SSR backend override                                    | OPTIONAL        | http://localhost:5000 when proxying          | https://api-testing.fibio.in when proxying      | https://api.fibio.in when proxying                                           |
| SEO_INDEXING_ENABLED                  | Frontend              | Optional; testing always noindex; enable only canonical production                        | KEEP            | false                                        | false                                           | true on canonical production only                                            |
| GOOGLE_SITE_VERIFICATION              | Frontend server/build | Optional public search verification metadata                                              | OPTIONAL        | blank                                        | blank                                           | retain if configured                                                         |
| BING_SITE_VERIFICATION                | Frontend server/build | Optional public search verification metadata                                              | OPTIONAL        | blank                                        | blank                                           | retain if configured                                                         |
| VERCEL_ENV                            | Frontend              | Platform-managed compatibility for former Vercel deployment                               | OPTIONAL        | unset                                        | unset on Railway                                | do not manufacture on Railway; leave platform-managed values alone on Vercel |
| VERCEL_PROJECT_PRODUCTION_URL         | Frontend              | Platform-managed compatibility for former Vercel deployment                               | OPTIONAL        | unset                                        | unset on Railway                                | do not manufacture on Railway; leave platform-managed values alone on Vercel |
| RAILPACK_NODE_VERSION                 | Both platform build   | Railpack build Node version override; not an application setting                          | KEEP            | installed Node                               | retain compatible version                       | retain compatible version; tested with Node 22.23.1                          |
| RAILWAY_ENVIRONMENT_ID                | Railway platform      | Automatically provided platform metadata; first two prevent local fallback                | RAILWAY MANAGED | unset                                        | platform value                                  | platform value; never remove or copy manually                                |
| RAILWAY_PROJECT_ID                    | Railway platform      | Automatically provided platform metadata; first two prevent local fallback                | RAILWAY MANAGED | unset                                        | platform value                                  | platform value; never remove or copy manually                                |
| RAILWAY_SERVICE_ID                    | Railway platform      | Automatically provided platform metadata; first two prevent local fallback                | RAILWAY MANAGED | unset                                        | platform value                                  | platform value; never remove or copy manually                                |
| RAILWAY_PUBLIC_DOMAIN                 | Railway platform      | Automatically provided platform metadata; first two prevent local fallback                | RAILWAY MANAGED | unset                                        | platform value                                  | platform value; never remove or copy manually                                |
| RAILWAY_PRIVATE_DOMAIN                | Railway platform      | Automatically provided platform metadata; first two prevent local fallback                | RAILWAY MANAGED | unset                                        | platform value                                  | platform value; never remove or copy manually                                |
| JEST_WORKER_ID                        | Automated tooling     | Derived automatically by test tooling; separate from APP_ENV                              | OPTIONAL        | do not set for normal app                    | do not set on Railway to bypass deployed policy | do not set on Railway; test command owns these                               |
| NODE_TEST_CONTEXT                     | Automated tooling     | Derived automatically by test tooling; separate from APP_ENV                              | OPTIONAL        | do not set for normal app                    | do not set on Railway to bypass deployed policy | do not set on Railway; test command owns these                               |
| NODE_OPTIONS                          | Automated tooling     | Derived automatically by test tooling; separate from APP_ENV                              | OPTIONAL        | do not set for normal app                    | do not set on Railway to bypass deployed policy | do not set on Railway; test command owns these                               |
| EDGE_PATH                             | Browser test CLI      | Optional browser executable override                                                      | OPTIONAL        | test-machine executable                      | not needed by service                           | not needed by service                                                        |

Legacy backend aliases `FRONTEND`/`frontend` and `TRUSTED`/`trusted`/`TRUSTED_ORIGIN`/`trusted_origin` remain accepted only for migration compatibility (optional, RENAME to FRONTEND_URL/TRUSTED_ORIGINS). No listed deployed variable is removed from code without checking usage. The obsolete names above have no active implementation usage; the ALLOW_MASTER_OTP occurrence is a rejection guard and regression test, and MSG91_SMS_TEMPLATE_ID appears only in a rejection test. Automatic platform variables are retained. Test-runner variables are tooling-derived; never add them to Railway.

## Six environment templates

These templates contain placeholders only. Retain existing deployed secret values and explicit provider controls; do not blindly overwrite existing Railway modes.

### local.frontend

```dotenv
# Public build values; rebuild after changes. Never put backend secrets here.
APP_ENV=development
NODE_ENV=development
NEXT_PUBLIC_API_URL=http://localhost:5000/api
NEXT_PUBLIC_SITE_URL=http://localhost:3000
SEO_INDEXING_ENABLED=false
# For the optional /api proxy, set NEXT_PUBLIC_API_URL=/api and uncomment:
# SERVER_API_URL=http://localhost:5000
```

### local.backend

```dotenv
# New environment template. Existing Railway deployments retain current explicit provider modes,
# scheduler/sync switches and ALL existing secrets. Do not blindly overwrite them.
APP_ENV=development
NODE_ENV=development
# PORT is assigned by Railway; 5000 is the local default.
FRONTEND_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:5000
TRUSTED_ORIGINS=
TRUST_PROXY_HOPS=0
COOKIE_SAME_SITE=lax
MONGO_URI=<retain-or-supply-environment-specific-replica-set-uri>
BETTER_AUTH_SECRET=<retain-existing-independent-auth-secret>
JWT_SECRET=<retain-existing-independent-admin-secret>
IMAGEKIT_PUBLIC_KEY=<retain-environment-imagekit-public-key>
IMAGEKIT_PRIVATE_KEY=<retain-environment-imagekit-private-key>
IMAGEKIT_URL_ENDPOINT=https://ik.imagekit.io/<your-id>
SMS_PROVIDER=mock
SMS_MOCK_LOG_OTP=false
LOG_DEVELOPMENT_OTP=false
MSG91_AUTH_KEY=
MSG91_OTP_TEMPLATE_ID=
# Defaults below NEVER activate real payments or shipping. Existing deployments KEEP their values.
RAZORPAY_MODE=mock
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
SHIPPING_MODE=mock
SHIPPING_SYNC_ENABLED=false
CANCELLATION_RECONCILIATION_ENABLED=false
REMITTANCE_SYNC_ENABLED=false
SHIPPING_REBOOK_ENABLED=false
# Controlled Phase 1 setup only. Review active fulfillment/reconciliation before changing a live value.
DISABLE_SCHEDULER=false
ENABLE_PUSH_STUB=false
FIREBASE_SERVICE_ACCOUNT_B64=
PUSH_ALLOWLIST_CUSTOMER_IDS=
```

### railway-testing.frontend

```dotenv
# Public build values; rebuild after changes. Never put backend secrets here.
APP_ENV=testing
NODE_ENV=production
NEXT_PUBLIC_API_URL=https://api-testing.fibio.in/api
NEXT_PUBLIC_SITE_URL=https://testing.fibio.in
SEO_INDEXING_ENABLED=false
# For the optional /api proxy, set NEXT_PUBLIC_API_URL=/api and uncomment:
# SERVER_API_URL=https://api-testing.fibio.in
```

### railway-testing.backend

```dotenv
# New environment template. Existing Railway deployments retain current explicit provider modes,
# scheduler/sync switches and ALL existing secrets. Do not blindly overwrite them.
APP_ENV=testing
NODE_ENV=production
# PORT is assigned by Railway; 5000 is the local default.
FRONTEND_URL=https://testing.fibio.in
BETTER_AUTH_URL=https://api-testing.fibio.in
TRUSTED_ORIGINS=
TRUST_PROXY_HOPS=0
COOKIE_SAME_SITE=lax
MONGO_URI=<retain-or-supply-environment-specific-replica-set-uri>
BETTER_AUTH_SECRET=<retain-existing-independent-auth-secret>
JWT_SECRET=<retain-existing-independent-admin-secret>
IMAGEKIT_PUBLIC_KEY=<retain-environment-imagekit-public-key>
IMAGEKIT_PRIVATE_KEY=<retain-environment-imagekit-private-key>
IMAGEKIT_URL_ENDPOINT=https://ik.imagekit.io/<your-id>
SMS_PROVIDER=msg91
SMS_MOCK_LOG_OTP=false
LOG_DEVELOPMENT_OTP=false
MSG91_AUTH_KEY=<retain-environment-msg91-auth-key>
MSG91_OTP_TEMPLATE_ID=<approved-sendotp-template-id>
# Defaults below NEVER activate real payments or shipping. Existing deployments KEEP their values.
RAZORPAY_MODE=test
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
SHIPPING_MODE=mock
SHIPPING_SYNC_ENABLED=false
CANCELLATION_RECONCILIATION_ENABLED=false
REMITTANCE_SYNC_ENABLED=false
SHIPPING_REBOOK_ENABLED=false
# Controlled Phase 1 setup only. Review active fulfillment/reconciliation before changing a live value.
DISABLE_SCHEDULER=true
ENABLE_PUSH_STUB=false
FIREBASE_SERVICE_ACCOUNT_B64=
PUSH_ALLOWLIST_CUSTOMER_IDS=
```

### railway-production.frontend

```dotenv
# Public build values; rebuild after changes. Never put backend secrets here.
APP_ENV=production
NODE_ENV=production
NEXT_PUBLIC_API_URL=https://api.fibio.in/api
NEXT_PUBLIC_SITE_URL=https://fibio.in
SEO_INDEXING_ENABLED=true
# For the optional /api proxy, set NEXT_PUBLIC_API_URL=/api and uncomment:
# SERVER_API_URL=https://api.fibio.in
```

### railway-production.backend

```dotenv
# New environment template. Existing Railway deployments retain current explicit provider modes,
# scheduler/sync switches and ALL existing secrets. Do not blindly overwrite them.
APP_ENV=production
NODE_ENV=production
# PORT is assigned by Railway; 5000 is the local default.
FRONTEND_URL=https://fibio.in
BETTER_AUTH_URL=https://api.fibio.in
TRUSTED_ORIGINS=
TRUST_PROXY_HOPS=0
COOKIE_SAME_SITE=lax
MONGO_URI=<retain-or-supply-environment-specific-replica-set-uri>
BETTER_AUTH_SECRET=<retain-existing-independent-auth-secret>
JWT_SECRET=<retain-existing-independent-admin-secret>
IMAGEKIT_PUBLIC_KEY=<retain-environment-imagekit-public-key>
IMAGEKIT_PRIVATE_KEY=<retain-environment-imagekit-private-key>
IMAGEKIT_URL_ENDPOINT=https://ik.imagekit.io/<your-id>
SMS_PROVIDER=msg91
SMS_MOCK_LOG_OTP=false
LOG_DEVELOPMENT_OTP=false
MSG91_AUTH_KEY=<retain-environment-msg91-auth-key>
MSG91_OTP_TEMPLATE_ID=<approved-sendotp-template-id>
# Defaults below NEVER activate real payments or shipping. Existing deployments KEEP their values.
RAZORPAY_MODE=mock
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
SHIPPING_MODE=mock
SHIPPING_SYNC_ENABLED=false
CANCELLATION_RECONCILIATION_ENABLED=false
REMITTANCE_SYNC_ENABLED=false
SHIPPING_REBOOK_ENABLED=false
# Controlled Phase 1 setup only. Review active fulfillment/reconciliation before changing a live value.
DISABLE_SCHEDULER=true
ENABLE_PUSH_STUB=false
FIREBASE_SERVICE_ACCOUNT_B64=
PUSH_ALLOWLIST_CUSTOMER_IDS=
```

## Manual authentication checks

- Confirm the public frontend/API origins, HTTPS certificate, exact CORS/trusted origins and credentialed requests on Railway. Use api.fibio.in or the reviewed same-origin proxy rather than depending on third-party cookies.
- Preserve both auth secrets, current explicit provider modes and sync switches. Never add test-runner, master-OTP or development flags to deployed services.
- Manually request a real MSG91 code only when ready; distinguish provider acceptance, dashboard delivery and actual handset receipt. Check that logs contain no code, complete mobile number or credentials.
- Verify new and returning customer sign-in, wrong/expired/exhausted codes, resend cooldown, change-number, duplicate clicks, concurrent verification, reload/session restoration, logout and deactivated-account rejection.
- Check cart/checkout/wishlist return destinations, guest cart/wishlist merges and rejected external or encoded redirects.
- Exercise 390/768/1366 layouts, a physical mobile keyboard, paste, OS autofill, backspace, focus and screen-reader errors.
- Test Chrome, Safari and Firefox with third-party cookies blocked. Test admin login/rotation/logout and role isolation independently.
- Live Railway authentication and real handset delivery are manual checks; automated tests use stubs. Do not enable live payments or shipping as part of this authentication migration.
