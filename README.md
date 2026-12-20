# oriz-books

Single-user book tracker for oriz.in/books/. Public reading lists; only the owner changes shelves. Reading happens in the Readest app; the old browser reader is gone (`/books/reader/*` answers 301 to `/books/`).

Stack: Astro (static, oriz-kit shell) served as Cloudflare Worker static assets. Only `/api/*` runs Worker code (Hono). D1 for data.

## Local

```
cd site
pnpm install
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm test
pnpm build
pnpm preview   # wrangler dev on http://localhost:8790
```

The kit is a sibling path inside oriz-site (`../../oriz-misc/subs/oriz-kit`), so build inside the oriz-site checkout.

## API

Public: `GET /api/shelves`, `GET /api/health`.
Sign-in check: `POST /api/auth/session` (Turnstile token in the body when `TURNSTILE_SECRET` is set, plus the ID token).
Private (Firebase ID token in `Authorization: Bearer`, verified in the Worker against Google's securetoken keys; only `OWNER_EMAIL` and/or `OWNER_UID` pass; 401 for no or bad token, 403 for another user): `GET /api/me`, `GET /api/lookup?q=`, `POST /api/books`, `PUT /api/books/:id/shelf`, `POST /api/sync/hardcover`, `POST /api/sync/openlibrary`, `GET /api/sync-log`.

Shelf pages show a small shelf picker under each cover for the owner only (after sign-in on this browser).

Goodreads, one time: `node scripts/goodreads-import.ts export.csv > gr.sql`, then `wrangler d1 execute oriz-books --remote --file gr.sql`.

## Sync

One Worker cron (`17 */6 * * *`) runs both jobs. Do not add cron triggers (free plan: 5 per account).

- Hardcover, two way. The site is the source of truth. For a book on both sides, the newer write wins by timestamp (site `shelves.updated_at` against Hardcover `user_books.updated_at`); the site wins a tie. Pull reads `me { user_books }`. Push uses `update_user_book(id, object: {status_id})`, or `insert_user_book(object: {book_id, status_id})` when the book has no library entry. An owner shelf change on the site is pushed at once when the book is linked to Hardcover. Status ids 1, 2, 3 map to want_to_read, reading, read; 4 (paused) maps to reading; 5 and 6 are skipped. At most 10 pushes per run; the rest go on the next run.
- Open Library, read only. Reads the public lists `https://openlibrary.org/people/<OPENLIBRARY_USER>/books/{want-to-read,currently-reading,already-read}.json`. Lower priority than the site: it only adds books the site does not have and never changes a site shelf. Nothing is written to Open Library and no login is stored.
- `sync_log` gets one row per change (source, direction, book, old shelf, new shelf, time) plus one summary row per run.
- Alerts: when a sync fails or the cron run throws, one short Telegram message goes out (`src/lib/notify.ts`, a small `notify` interface). If `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID` is unset, the alert is skipped and logged.

## Owner steps (not done by the build)

1. D1: run `wrangler d1 migrations apply oriz-books --remote` after each new file in `site/migrations/`.
2. Worker secrets: `HARDCOVER_TOKEN` (hardcover.app, Settings, API), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. Public var `OPENLIBRARY_USER` is in `wrangler.jsonc`.
3. Deploy: `cd site && pnpm build && wrangler deploy`. The site is served at `oriz.in/books/` through the zone route `oriz.in/books*`.
4. Owner sign-in (Firebase, shared project `oriz-in`, no Cloudflare Access):
   - Worker secrets: `wrangler secret put OWNER_EMAIL` (and/or `OWNER_UID`). Never commit them. Unset means nobody gets in.
   - `FIREBASE_PROJECT_ID` is a public var in `wrangler.jsonc`.
   - Build env: `PUBLIC_FIREBASE_API_KEY`, `PUBLIC_FIREBASE_AUTH_DOMAIN`, `PUBLIC_FIREBASE_PROJECT_ID`, `PUBLIC_FIREBASE_APP_ID`. Empty means sign-in shows as not set up.
   - Turnstile on `/sign-in/`: build env `PUBLIC_TURNSTILE_SITE_KEY`, Worker secret `TURNSTILE_SECRET`. Empty key means the widget is not loaded. Test keys are in `site/.dev.vars.example`.
5. Backup Action secrets on this repo: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `AGE_RECIPIENT` (`age-keygen`, keep the private key offline), `LIBRARY_TOKEN`.
6. Oracle: see `oracle/README.md`.

License: AGPL-3.0-or-later.
