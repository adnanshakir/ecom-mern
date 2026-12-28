# Fibio browser tests

Run from the project root with Node 24 and the project's pnpm version. Install the client and server dependencies first. Stop any client dev server using the same Next build directory. Ports 3138 and 5138 must be free.

```sh
pnpm test:e2e:setup
pnpm test:auth
pnpm test:auth --headed
pnpm test:report
```

The first local run may download MongoDB. The local runner launches Next and an Express listener on loopback, uses the existing mock SMS fixture and a disposable MongoDB replica set, then closes both. It checks invalid input, cooldown UI, wrong code, registration, return login, record counts, sessions, cart and wishlist navigation and logout. The cart check does not add items or check guest merging. HTML reports and failure recordings are local. CI retains local failures for three days.

## Deployed smoke

Run `pnpm test:auth:live` outside CI. Use an authorized test phone. Enter the number, request one real SMS and verify manually in the opened browser within three minutes. The rest runs automatically. This can create a customer and consume SMS credit. Use an empty test account. It does not clear data, place orders or exercise admin routes. It disables screenshots, traces and videos. Avoid debug logging. If interrupted, sign out in the test browser if possible.

## Other commands

`pnpm test:e2e` runs the local Playwright suite. `pnpm test:checkout` and `pnpm test:shipping` run existing regression tests, not live provider operations.

## Railway origins

Only after the origin config tests pass, set the backend variable `FRONTEND_URL=https://www.fibio.in,https://fibio.in` and remove `TRUSTED_ORIGINS` in the same deployment if it contains no other origins. Keep `BETTER_AUTH_URL=https://www.fibio.in` for the same-origin proxy. The first frontend URL is canonical. Explicit legacy origins remain supported during migration.
