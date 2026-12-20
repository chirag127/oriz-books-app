// Sync jobs: two-way Hardcover, read-only Open Library, and the cron run that alerts on failure.
// Free plan: 50 subrequests per invocation and D1 calls count, so writes go in batches (one batch is one query).
import { fetchLibrary, pushShelf, type MappedBook } from '../src/lib/hardcover';
import { notifierFromEnv, type NotifyEnv } from '../src/lib/notify';
import { fetchReadingLogs } from '../src/lib/openlibrary';
import { moveToShelf, type Shelf } from '../src/lib/shelves';
import { matchKey, planHardcover, toIso, type SiteBook } from '../src/lib/sync';

export interface SyncEnv extends NotifyEnv {
  DB: D1Database;
  HARDCOVER_TOKEN?: string;
  /** Public Open Library username whose reading log is read. Unset means the source is off. */
  OPENLIBRARY_USER?: string;
}
export interface SyncDeps { fetcher: typeof fetch; now: () => string; log: (msg: string) => void }
export interface SyncResult {
  source: 'hardcover' | 'openlibrary';
  status: 'ok' | 'error' | 'skipped';
  items: number;
  /** Books added or moved on the site. */
  changes: number;
  /** Shelves written to Hardcover. */
  pushed: number;
  detail?: string;
}

/** Each push costs one or two subrequests (free plan: 50 per run, D1 included); the rest wait for the next run. */
export const MAX_PUSHES = 10;
const BATCH = 100;

export function liveDeps(): SyncDeps {
  const fetcher: typeof fetch = (input, init) => fetch(input, init);
  return { fetcher, now: () => new Date().toISOString(), log: (m) => console.log(m) };
}

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

interface LogRow {
  source: 'hardcover' | 'openlibrary' | 'site';
  status: 'ok' | 'error';
  at: string;
  direction?: 'pull' | 'push' | null;
  bookId?: number | null;
  old?: Shelf | null;
  next?: Shelf | null;
  detail?: string | null;
  items?: number;
}

export function logRow(db: D1Database, r: LogRow): D1PreparedStatement {
  return db.prepare(
    'INSERT INTO sync_log (source, status, direction, book_id, old_shelf, new_shelf, detail, items, ran_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)',
  ).bind(r.source, r.status, r.direction ?? null, r.bookId ?? null, r.old ?? null, r.next ?? null, r.detail ?? null, r.items ?? 0, r.at);
}

async function runBatches(db: D1Database, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += BATCH) await db.batch(stmts.slice(i, i + BATCH));
}

/** An ISBN only when no other book has it yet (books_isbn13 is unique). */
const FREE_ISBN = (p: string) => `(SELECT CASE WHEN ${p} IS NULL OR EXISTS (SELECT 1 FROM books WHERE isbn13 = ${p}) THEN NULL ELSE ${p} END)`;

const SITE_BOOKS = `SELECT b.id, b.title, b.authors, b.isbn13, b.ol_key, b.cover_id, b.hardcover_id, b.hc_user_book_id,
  s.shelf, s.started_at, s.finished_at, s.rating, s.updated_at FROM books b JOIN shelves s ON s.book_id = b.id ORDER BY b.id`;

function hardcoverDates(b: MappedBook, prev: SiteBook | null, at: string) {
  const d = moveToShelf(prev ? { shelf: prev.shelf, started_at: prev.started_at, finished_at: prev.finished_at } : null, b.shelf, at);
  return { started_at: b.shelf === 'want_to_read' ? null : (b.started_at ?? d.started_at), finished_at: b.shelf === 'read' ? (b.finished_at ?? d.finished_at) : null };
}

/** Pull the owner's Hardcover shelves, push newer site shelves back, and log every change. */
export async function syncHardcover(env: SyncEnv, deps: SyncDeps): Promise<SyncResult> {
  const base = { source: 'hardcover' as const, items: 0, changes: 0, pushed: 0 };
  const token = env.HARDCOVER_TOKEN?.trim();
  if (!token) { deps.log('hardcover: skipped, HARDCOVER_TOKEN is not set'); return { ...base, status: 'skipped' }; }
  const at = deps.now();
  const db = env.DB;
  const fail = async (e: unknown): Promise<SyncResult> => {
    const detail = short(e);
    await logRow(db, { source: 'hardcover', status: 'error', detail, at }).run();
    return { ...base, status: 'error', detail };
  };

  let hc: MappedBook[];
  let site: SiteBook[];
  try {
    hc = await fetchLibrary(token, deps.fetcher);
    site = (await db.prepare(SITE_BOOKS).all<SiteBook>()).results;
  } catch (e) { return fail(e); }

  const plan = planHardcover(site, hc);
  const stmts: D1PreparedStatement[] = [];
  for (const b of plan.inserts) {
    const d = hardcoverDates(b, null, at);
    stmts.push(db.prepare(
      `INSERT INTO books (title, authors, isbn13, pages, hardcover_id, hc_user_book_id) VALUES (?1, ?2, ${FREE_ISBN('?3')}, ?4, ?5, ?6)
       ON CONFLICT(hardcover_id) DO UPDATE SET hc_user_book_id = excluded.hc_user_book_id`,
    ).bind(b.title, b.authors, b.isbn13, b.pages, b.hardcover_id, b.user_book_id));
    stmts.push(db.prepare(
      `INSERT INTO shelves (book_id, shelf, started_at, finished_at, rating, updated_at) SELECT id, ?2, ?3, ?4, ?5, ?6 FROM books WHERE hardcover_id = ?1
       ON CONFLICT(book_id) DO NOTHING`,
    ).bind(b.hardcover_id, b.shelf, d.started_at, d.finished_at, b.rating, toIso(b.updated_at, at)));
    stmts.push(db.prepare(
      "INSERT INTO sync_log (source, status, direction, book_id, old_shelf, new_shelf, items, ran_at) SELECT 'hardcover', 'ok', 'pull', id, NULL, ?2, 0, ?3 FROM books WHERE hardcover_id = ?1",
    ).bind(b.hardcover_id, b.shelf, at));
  }
  for (const p of plan.pulls) {
    const d = hardcoverDates(p.book, p.prev, at);
    stmts.push(db.prepare('UPDATE shelves SET shelf = ?2, started_at = ?3, finished_at = ?4, rating = COALESCE(?5, rating), updated_at = ?6 WHERE book_id = ?1')
      .bind(p.id, p.book.shelf, d.started_at, d.finished_at, p.book.rating, toIso(p.book.updated_at, at)));
    stmts.push(logRow(db, { source: 'hardcover', status: 'ok', direction: 'pull', bookId: p.id, old: p.old, next: p.book.shelf, at }));
  }
  for (const l of plan.links) {
    stmts.push(db.prepare(`UPDATE books SET hardcover_id = ?2, hc_user_book_id = ?3, isbn13 = COALESCE(isbn13, ${FREE_ISBN('?4')}), pages = COALESCE(pages, ?5), updated_at = ?6 WHERE id = ?1`)
      .bind(l.id, l.book.hardcover_id, l.book.user_book_id, l.book.isbn13, l.book.pages, at));
  }
  // Reading progress from Hardcover feeds the "% read" line on the shelves. One row only when it changed.
  for (const b of hc) {
    if (b.shelf !== 'reading' || b.percent == null) continue;
    stmts.push(db.prepare(
      `INSERT INTO progress (book_id, device, percent) SELECT id, 'hardcover', ?2 FROM books WHERE hardcover_id = ?1
       AND ?2 IS NOT (SELECT p.percent FROM progress p WHERE p.book_id = books.id ORDER BY p.recorded_at DESC, p.id DESC LIMIT 1)`,
    ).bind(b.hardcover_id, b.percent));
  }
  try { await runBatches(db, stmts); } catch (e) { return fail(e); }

  if (plan.pushes.length > MAX_PUSHES) deps.log(`hardcover: ${plan.pushes.length - MAX_PUSHES} pushes left for the next run`);
  const after: D1PreparedStatement[] = [];
  const errors: string[] = [];
  let pushed = 0;
  for (const p of plan.pushes.slice(0, MAX_PUSHES)) {
    try {
      const r = await pushShelf(token, { userBookId: p.userBookId, bookId: p.bookId, shelf: p.to }, deps.fetcher);
      pushed++;
      after.push(logRow(db, { source: 'hardcover', status: 'ok', direction: 'push', bookId: p.id, old: p.from, next: p.to, at }));
      if (r.userBookId !== p.userBookId) after.push(db.prepare('UPDATE books SET hc_user_book_id = ?2 WHERE id = ?1').bind(p.id, r.userBookId));
    } catch (e) {
      errors.push(short(e));
      after.push(logRow(db, { source: 'hardcover', status: 'error', direction: 'push', bookId: p.id, old: p.from, next: p.to, detail: short(e), at }));
    }
  }
  const detail = errors.length ? `${errors.length} push failed: ${errors[0]}`.slice(0, 500) : undefined;
  const status = errors.length ? 'error' : 'ok';
  after.push(logRow(db, { source: 'hardcover', status, items: hc.length, detail, at }));
  await runBatches(db, after);
  return { ...base, status, items: hc.length, changes: plan.inserts.length + plan.pulls.length, pushed, ...(detail ? { detail } : {}) };
}

export interface OwnerBook { id: number; hardcover_id: number | null; hc_user_book_id: number | null }
export type PushResult = { status: 'ok' | 'local' | 'error'; detail?: string };

/** After the owner moves a book on the site: write it to Hardcover when the book is linked, and log it either way. */
export async function pushOwnerChange(
  env: Pick<SyncEnv, 'DB' | 'HARDCOVER_TOKEN'>, deps: Pick<SyncDeps, 'fetcher' | 'now'>, book: OwnerBook, from: Shelf | null, to: Shelf,
): Promise<PushResult> {
  const at = deps.now();
  const token = env.HARDCOVER_TOKEN?.trim();
  if (book.hardcover_id == null || !token) {
    const detail = book.hardcover_id == null ? undefined : 'HARDCOVER_TOKEN is not set; the next sync pushes it';
    await logRow(env.DB, { source: 'site', status: 'ok', bookId: book.id, old: from, next: to, detail, at }).run();
    return detail ? { status: 'local', detail } : { status: 'local' };
  }
  try {
    const r = await pushShelf(token, { userBookId: book.hc_user_book_id, bookId: book.hardcover_id, shelf: to }, deps.fetcher);
    const stmts = [logRow(env.DB, { source: 'hardcover', status: 'ok', direction: 'push', bookId: book.id, old: from, next: to, at })];
    if (r.userBookId !== book.hc_user_book_id) stmts.push(env.DB.prepare('UPDATE books SET hc_user_book_id = ?2 WHERE id = ?1').bind(book.id, r.userBookId));
    await env.DB.batch(stmts);
    return { status: 'ok' };
  } catch (e) {
    const detail = short(e);
    await logRow(env.DB, { source: 'hardcover', status: 'error', direction: 'push', bookId: book.id, old: from, next: to, detail, at }).run();
    return { status: 'error', detail };
  }
}

/**
 * Read-only Open Library source with lower priority than the site: it only adds books the site does not have.
 * It never changes a shelf the site already holds, and never writes to Open Library.
 */
export async function syncOpenLibrary(env: SyncEnv, deps: SyncDeps): Promise<SyncResult> {
  const base = { source: 'openlibrary' as const, items: 0, changes: 0, pushed: 0 };
  const user = env.OPENLIBRARY_USER?.trim();
  if (!user) { deps.log('openlibrary: skipped, OPENLIBRARY_USER is not set'); return { ...base, status: 'skipped' }; }
  const at = deps.now();
  const db = env.DB;
  const fail = async (e: unknown): Promise<SyncResult> => {
    const detail = short(e);
    await logRow(db, { source: 'openlibrary', status: 'error', detail, at }).run();
    return { ...base, status: 'error', detail };
  };

  let entries: Awaited<ReturnType<typeof fetchReadingLogs>>;
  let site: { id: number; title: string; authors: string; ol_key: string | null; cover_id: number | null }[];
  try {
    entries = await fetchReadingLogs(user, deps.fetcher);
    site = (await db.prepare('SELECT id, title, authors, ol_key, cover_id FROM books ORDER BY id').all<(typeof site)[number]>()).results;
  } catch (e) { return fail(e); }

  const byOl = new Map<string, (typeof site)[number]>();
  const byKey = new Map<string, (typeof site)[number]>();
  for (const s of site) {
    if (s.ol_key && !byOl.has(s.ol_key)) byOl.set(s.ol_key, s);
    const k = matchKey(s.title, s.authors);
    if (!byKey.has(k)) byKey.set(k, s);
  }
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  let changes = 0;
  for (const e of entries) {
    if (seen.has(e.ol_key)) continue;
    seen.add(e.ol_key);
    const s = byOl.get(e.ol_key) ?? byKey.get(matchKey(e.title, e.authors));
    if (s) {
      // Known book: fill missing Open Library ids only. The site shelf stays as it is.
      if (!s.ol_key || (s.cover_id == null && e.cover_id != null)) {
        stmts.push(db.prepare('UPDATE books SET ol_key = COALESCE(ol_key, ?2), cover_id = COALESCE(cover_id, ?3) WHERE id = ?1').bind(s.id, e.ol_key, e.cover_id));
      }
      continue;
    }
    changes++;
    const when = e.logged_at ?? at;
    const newest = '(SELECT max(id) FROM books WHERE ol_key = ?1)';
    stmts.push(db.prepare('INSERT INTO books (title, authors, ol_key, cover_id) VALUES (?1, ?2, ?3, ?4)').bind(e.title, e.authors, e.ol_key, e.cover_id));
    stmts.push(db.prepare(`INSERT INTO shelves (book_id, shelf, started_at, finished_at, updated_at) VALUES (${newest}, ?2, NULL, ?3, ?4)`)
      .bind(e.ol_key, e.shelf, e.shelf === 'read' ? when.slice(0, 10) : null, when));
    stmts.push(db.prepare(`INSERT INTO sync_log (source, status, direction, book_id, old_shelf, new_shelf, items, ran_at) VALUES ('openlibrary', 'ok', 'pull', ${newest}, NULL, ?2, 0, ?3)`)
      .bind(e.ol_key, e.shelf, at));
  }
  stmts.push(logRow(db, { source: 'openlibrary', status: 'ok', items: entries.length, at }));
  try { await runBatches(db, stmts); } catch (e) { return fail(e); }
  return { ...base, status: 'ok', items: entries.length, changes };
}

/** The 6-hourly cron run. One short alert when a sync fails or a job throws. Never throws itself. */
export async function cron(env: SyncEnv, deps: SyncDeps = liveDeps()): Promise<SyncResult[] | null> {
  const notifier = notifierFromEnv(env, deps);
  const results: SyncResult[] = [];
  const thrown: string[] = [];
  for (const job of [syncHardcover, syncOpenLibrary]) {
    try { results.push(await job(env, deps)); } catch (e) { thrown.push(short(e)); deps.log(`cron: ${short(e)}`); }
  }
  const failed = results.filter((r) => r.status === 'error').map((r) => `${r.source}: ${(r.detail ?? 'error').slice(0, 200)}`);
  if (thrown.length) await notifier.send(`ORIZ Books cron run failed: ${[...thrown.map((t) => t.slice(0, 200)), ...failed].join('; ')}`.slice(0, 500));
  else if (failed.length) await notifier.send(`ORIZ Books sync failed. ${failed.join('; ')}`.slice(0, 500));
  return thrown.length ? null : results;
}
