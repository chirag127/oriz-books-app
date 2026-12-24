// HTTP API on Hono (portable: Workers now, Node or another host later). Config comes from env bindings.
import { Hono, type MiddlewareHandler } from 'hono';
import { isOwner, verifyFirebaseIdToken } from '../src/lib/firebase-token';
import { searchOpenLibrary } from '../src/lib/openlibrary';
import { isShelf, moveToShelf, type Shelf } from '../src/lib/shelves';
import { verifyTurnstile } from '../src/lib/turnstile';
import { cron, liveDeps, pushOwnerChange, syncHardcover, syncOpenLibrary, type SyncEnv } from './sync';

export interface Env extends SyncEnv {
  ASSETS: Fetcher;
  /** Firebase project whose ID tokens are accepted (public value). */
  FIREBASE_PROJECT_ID: string;
  /** The only account allowed on private routes. Set one or both as Worker secrets; never commit them. */
  OWNER_EMAIL?: string;
  OWNER_UID?: string;
  /** Turnstile secret for the sign-in check. Unset means the check is off (the widget is not loaded either). */
  TURNSTILE_SECRET?: string;
  /** Local only: skip the owner check on localhost. Never set in production. */
  DEV_SKIP_AUTH?: string;
}
type App = { Bindings: Env };

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** 401 when the Firebase ID token is missing or invalid, 403 when it belongs to someone other than the owner. */
async function requireOwner(req: Request, env: Env): Promise<Response | null> {
  const host = new URL(req.url).hostname;
  if (env.DEV_SKIP_AUTH === '1' && (host === 'localhost' || host === '127.0.0.1')) return null;
  if (!env.FIREBASE_PROJECT_ID) return json({ error: 'server-misconfigured', detail: 'FIREBASE_PROJECT_ID is not set' }, 500);
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  let claims;
  try {
    claims = await verifyFirebaseIdToken(m?.[1], env.FIREBASE_PROJECT_ID);
  } catch (e) {
    return json({ error: 'unauthorized', detail: (e as Error).message }, 401);
  }
  if (!isOwner(claims, { email: env.OWNER_EMAIL, uid: env.OWNER_UID })) return json({ error: 'forbidden', detail: 'not the owner' }, 403);
  return null;
}

const ownerOnly: MiddlewareHandler<App> = async (c, next) => {
  const denied = await requireOwner(c.req.raw, c.env);
  if (denied) return denied;
  await next();
};

/** Sign-in form check: Turnstile first (when TURNSTILE_SECRET is set), then the owner token. */
async function signInCheck(req: Request, env: Env): Promise<Response> {
  let turnstile: 'verified' | 'off' = 'off';
  if (env.TURNSTILE_SECRET) {
    const body = (await req.json().catch(() => ({}))) as { turnstileToken?: unknown };
    const ok = await verifyTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, { remoteip: req.headers.get('cf-connecting-ip') ?? undefined });
    if (!ok) return json({ error: 'captcha-failed' }, 403);
    turnstile = 'verified';
  }
  const denied = await requireOwner(req, env);
  if (denied) return denied;
  return json({ owner: true, turnstile });
}

type BookRow = { id: number; hardcover_id: number | null; hc_user_book_id: number | null; shelf: Shelf | null; started_at: string | null; finished_at: string | null };

async function setShelf(env: Env, book: BookRow, shelf: Shelf, now: string, rating?: number | null) {
  const s = moveToShelf(book.shelf ? { shelf: book.shelf, started_at: book.started_at, finished_at: book.finished_at } : null, shelf, now);
  await env.DB.prepare(
    `INSERT INTO shelves (book_id, shelf, started_at, finished_at, rating, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(book_id) DO UPDATE SET shelf = ?2, started_at = ?3, finished_at = ?4, rating = COALESCE(?5, rating), updated_at = ?6`,
  ).bind(book.id, s.shelf, s.started_at, s.finished_at, rating ?? null, now).run();
  return s;
}

const api = new Hono<App>({ strict: false });

// Public reads.
api.get('/api/shelves', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT b.id, b.title, b.authors, b.isbn13, b.cover_id, b.pages, s.shelf, s.started_at, s.finished_at, s.rating, (SELECT percent FROM progress WHERE book_id = b.id ORDER BY recorded_at DESC, id DESC LIMIT 1) AS percent FROM books b JOIN shelves s ON s.book_id = b.id ORDER BY s.updated_at DESC',
  ).all();
  return json({ books: results });
});
api.get('/api/health', () => json({ ok: true }));
api.post('/api/auth/session', (c) => signInCheck(c.req.raw, c.env));

// Everything below is private.
api.use('/api/*', ownerOnly);
api.get('/api/me', () => json({ owner: true }));
api.get('/api/lookup', async (c) => json({ results: await searchOpenLibrary(c.req.query('q') ?? '') }));
api.get('/api/sync-log', async (c) => json({ log: (await c.env.DB.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 50').all()).results }));
api.post('/api/sync/hardcover', async (c) => json(await syncHardcover(c.env, liveDeps())));
api.post('/api/sync/openlibrary', async (c) => json(await syncOpenLibrary(c.env, liveDeps())));

api.post('/api/books', async (c) => {
  const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!b || Array.isArray(b) || typeof b !== 'object') return json({ error: 'book must be an object' }, 400);
  if (typeof b.title !== 'string' || !b.title.trim()) return json({ error: 'title required' }, 400);
  for (const field of ['authors', 'isbn13', 'ol_key']) {
    if (b[field] != null && typeof b[field] !== 'string') return json({ error: `${field} must be a string` }, 400);
  }
  for (const field of ['cover_id', 'pages']) {
    if (b[field] != null && (typeof b[field] !== 'number' || !Number.isSafeInteger(b[field]) || (b[field] as number) < 0)) {
      return json({ error: `${field} must be a nonnegative integer` }, 400);
    }
  }
  if (b.shelf !== undefined && !isShelf(b.shelf)) return json({ error: 'shelf must be want_to_read, reading or read' }, 400);
  const shelf: Shelf = isShelf(b.shelf) ? b.shelf : 'want_to_read';
  const now = liveDeps().now();
  const s = moveToShelf(null, shelf, now);
  // A new book has no remote link: its book, shelf and local log form one D1 transaction.
  // shelves.book_id is its INTEGER PRIMARY KEY, so the shelf insert preserves the new book id.
  const [insert] = await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO books (title, authors, isbn13, ol_key, cover_id, pages) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(b.title.trim(), b.authors ?? '', b.isbn13 ?? null, b.ol_key ?? null, b.cover_id ?? null, b.pages ?? null),
    c.env.DB.prepare('INSERT INTO shelves (book_id, shelf, started_at, finished_at, updated_at) VALUES (last_insert_rowid(), ?, ?, ?, ?)')
      .bind(s.shelf, s.started_at, s.finished_at, now),
    c.env.DB.prepare("INSERT INTO sync_log (source, status, book_id, old_shelf, new_shelf, ran_at) VALUES ('site', 'ok', last_insert_rowid(), NULL, ?, ?)")
      .bind(shelf, now),
  ]);
  return json({ id: insert.meta.last_row_id }, 201);
});

// Owner moves a book between shelves. The site is the source of truth; linked books are written to Hardcover too.
api.put('/api/books/:id{[0-9]+}/shelf', async (c) => {
  const b = await c.req.json().catch(() => null) as { shelf?: unknown; rating?: number } | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || !isShelf(b.shelf)) return json({ error: 'shelf must be want_to_read, reading or read' }, 400);
  if (b.rating != null && (typeof b.rating !== 'number' || !Number.isFinite(b.rating))) return json({ error: 'rating must be a finite number' }, 400);
  const book = await c.env.DB.prepare(
    'SELECT b.id, b.hardcover_id, b.hc_user_book_id, s.shelf, s.started_at, s.finished_at FROM books b LEFT JOIN shelves s ON s.book_id = b.id WHERE b.id = ?',
  ).bind(Number(c.req.param('id'))).first<BookRow>();
  if (!book) return json({ error: 'no such book' }, 404);
  if (book.shelf === b.shelf && b.rating == null) {
    return json({ shelf: book.shelf, started_at: book.started_at, finished_at: book.finished_at, sync: { status: 'unchanged' } });
  }
  const deps = liveDeps();
  const s = await setShelf(c.env, book, b.shelf, deps.now(), b.rating);
  const sync = book.shelf === b.shelf ? { status: 'unchanged' } : await pushOwnerChange(c.env, deps, book, book.shelf, b.shelf);
  return json({ ...s, sync });
});

api.all('/api/*', () => json({ error: 'not found' }, 404));

const app = new Hono<App>({ strict: false });
app.onError((e) => json({ error: e.message }, 500));
// Served under /books today; /api is accepted too so the Worker also works at a domain root.
app.route('/books', api);
app.route('/', api);
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch(req: Request, env: Env, ctx?: ExecutionContext) {
    return app.fetch(req, env, ctx);
  },
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Reuses the one existing cron trigger. cron() never throws; it alerts through notify instead.
    ctx.waitUntil(cron(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
