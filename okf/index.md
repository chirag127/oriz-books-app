---
okf_version: "0.3"
title: "oriz-books knowledge"
description: "Repository scope, commands, and navigation for oriz-books within the ORIZ site family."
license: AGPL-3.0-or-later
---

# oriz-books knowledge

ORIZ Books: a single-user book tracker for oriz.in/books/.

## Scope and ownership

- Checkout: `subs/oriz-books` inside `oriz-site`.
- This repository owns its local source, commands, architecture, decisions, and review lessons. Family policy and routing belong to the [ORIZ umbrella](../../../okf/index.md).
- Catalog path: `/books/`; declared category: `books`. Manifest status is catalog metadata, not a fresh deployment check.
- This checkout has no checked-out child repositories declared in its root `.gitmodules`.

## Commands

Commands below are taken from the checked-out package manifests. Run them in the listed directory; deploy and publishing commands are not implied by a build.

### `site`

Source: [site/package.json](../site/package.json).

`pnpm install` installs this package.

| Command | Script |
| --- | --- |
| `pnpm run dev` | `astro build && wrangler dev` |
| `pnpm run build` | `astro build && node scripts/place-redirects.mjs` |
| `pnpm run preview` | `wrangler dev --port 8790` |
| `pnpm run test` | `vitest run` |
| `pnpm run typecheck` | `tsc --noEmit -p tsconfig.json` |
| `pnpm run db:migrate:local` | `wrangler d1 migrations apply oriz-books --local` |
| `pnpm run import:goodreads` | `node scripts/goodreads-import.ts` |
| `pnpm run axe` | `node scripts/axe-check.mjs` |

## Local sources

- [README.md](../README.md)
- [oriz.json](../oriz.json)

Package scripts and `.gitmodules` describe this checkout. Older README names and URLs may describe a retired deployment; use the umbrella route table before deploying.

## Book-list asset

- [500 books to succeed](500-books-to-succeed.json) - copied without modification from the workspace book-list asset on December 22, 2026. The JSON contains book metadata (`title`, `author`, `year`, `public_domain`), not book texts or a new rights verification.
