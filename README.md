# oriz-books

Single-user book tracker and reader for books.oriz.in. Public reading lists, private reader.

Stack: Astro (static, oriz-kit shell) served as Cloudflare Worker static assets. Only `/api/*` runs Worker code. D1 for data. foliate-js (EPUB) and pdf.js (PDF) in the browser. Book files live in the private repo `chirag127/oriz-books-library`.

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
Private (Firebase ID token in `Authorization: Bearer`, verified in the Worker against Google's securetoken keys; only `OWNER_EMAIL` and/or `OWNER_UID` pass; 401 for no or bad token, 403 for another user): `GET /api/lookup?q=`, `POST /api/books`, `PUT /api/books/:id/shelf`, `GET|POST /api/books/:id/progress`, `GET /api/books/:id/file`, `POST /api/books/:id/import`, `POST /api/sync/hardcover`, `GET /api/sync-log`.

Import sources (legal only): `{"source":"gutenberg","id":1342}`, `{"source":"standardebooks","id":"jane-austen/pride-and-prejudice"}`, `{"source":"archive","id":"<item>"}` (must be marked public domain or open license), `{"source":"user","url":"https://..."}` for files you own. Files over 95 MB: attach to a Release in the library repo by hand.

Goodreads, one time: `node scripts/goodreads-import.ts export.csv > gr.sql`, then `wrangler d1 execute oriz-books --remote --file gr.sql`.

## Owner steps (not done by the build)

1. D1: `wrangler d1 create oriz-books`. Paste the id into `site/wrangler.jsonc`. Run `wrangler d1 migrations apply oriz-books --remote`.
2. Secrets: `wrangler secret put HARDCOVER_TOKEN` (from hardcover.app, Settings, API). `wrangler secret put GITHUB_TOKEN` (fine-grained, Contents read and write on oriz-books-library only).
3. Deploy: `cd site && pnpm build && wrangler deploy`. Attach the custom domain `books.oriz.in` in the dashboard (Workers, oriz-books, Domains).
4. Owner sign-in (Firebase, shared project `oriz-app`, no Cloudflare Access):
   - Worker secrets: `wrangler secret put OWNER_EMAIL` (and/or `OWNER_UID`). Never commit them. Unset means nobody gets in.
   - `FIREBASE_PROJECT_ID` is a public var in `wrangler.jsonc`.
   - Build env: `PUBLIC_FIREBASE_API_KEY`, `PUBLIC_FIREBASE_AUTH_DOMAIN`, `PUBLIC_FIREBASE_PROJECT_ID`, `PUBLIC_FIREBASE_APP_ID`. Empty means sign-in shows as not set up.
   - Turnstile on `/sign-in/`: build env `PUBLIC_TURNSTILE_SITE_KEY`, Worker secret `TURNSTILE_SECRET`. Empty key means the widget is not loaded. Test keys are in `site/.dev.vars.example`.
5. Backup Action secrets on this repo: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `AGE_RECIPIENT` (`age-keygen`, keep the private key offline), `LIBRARY_TOKEN`.
6. Oracle: see `oracle/README.md`.

Hardcover sync runs every 6 hours by Worker cron. Status ids 1, 2, 3 map to want_to_read, reading, read; 4 (paused) maps to reading; 5 and 6 are skipped.

License: AGPL-3.0-or-later.
