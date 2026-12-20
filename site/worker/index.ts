import { isOwner, verifyFirebaseIdToken } from '../src/lib/firebase-token';
import { fetchLibrary } from '../src/lib/hardcover';
import { searchOpenLibrary } from '../src/lib/openlibrary';
import { classifyUrl, formatFromName, gutenbergEpubUrl, isArchivePublicDomain, standardEbooksEpubUrl } from '../src/lib/legal-sources';
import { isShelf, moveToShelf, shelfForProgress, type Shelf, type ShelfState } from '../src/lib/shelves';
import { verifyTurnstile } from '../src/lib/turnstile';

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  LIBRARY_REPO: string;
  /** Firebase project whose ID tokens are accepted (public value). */
  FIREBASE_PROJECT_ID: string;
  /** The only account allowed on private routes. Set one or both as Worker secrets; never commit them. */
  OWNER_EMAIL?: string;
  OWNER_UID?: string;
  /** Turnstile secret for the sign-in check. Unset means the check is off (the widget is not loaded either). */
  TURNSTILE_SECRET?: string;
  HARDCOVER_TOKEN?: string;
  GITHUB_TOKEN?: string;
  /** Local only: skip the owner check on localhost. Never set in production. */
  DEV_SKIP_AUTH?: string;
}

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

async function currentShelf(env: Env, bookId: number): Promise<ShelfState | null> {
  return env.DB.prepare('SELECT shelf, started_at, finished_at FROM shelves WHERE book_id = ?').bind(bookId).first<ShelfState>();
}

async function setShelf(env: Env, bookId: number, shelf: Shelf, rating?: number | null) {
  const now = new Date().toISOString();
  const s = moveToShelf(await currentShelf(env, bookId), shelf, now);
  await env.DB.prepare(
    `INSERT INTO shelves (book_id, shelf, started_at, finished_at, rating, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(book_id) DO UPDATE SET shelf = ?2, started_at = ?3, finished_at = ?4, rating = COALESCE(?5, rating), updated_at = ?6`,
  ).bind(bookId, s.shelf, s.started_at, s.finished_at, rating ?? null, now).run();
  return s;
}

export async function syncHardcover(env: Env): Promise<number> {
  if (!env.HARDCOVER_TOKEN) throw new Error('HARDCOVER_TOKEN secret is not set');
  try {
    const books = await fetchLibrary(env.HARDCOVER_TOKEN);
    const stmts: D1PreparedStatement[] = [];
    for (const b of books) {
      stmts.push(env.DB.prepare(
        `INSERT INTO books (title, authors, isbn13, pages, hardcover_id) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(hardcover_id) DO UPDATE SET title = ?1, authors = ?2, isbn13 = COALESCE(?3, isbn13), pages = COALESCE(?4, pages), updated_at = datetime('now')`,
      ).bind(b.title, b.authors, b.isbn13, b.pages, b.hardcover_id));
      stmts.push(env.DB.prepare(
        `INSERT INTO shelves (book_id, shelf, started_at, finished_at, rating) SELECT id, ?2, ?3, ?4, ?5 FROM books WHERE hardcover_id = ?1
         ON CONFLICT(book_id) DO UPDATE SET shelf = ?2, started_at = ?3, finished_at = ?4, rating = ?5, updated_at = datetime('now')`,
      ).bind(b.hardcover_id, b.shelf, b.started_at, b.finished_at, b.rating));
    }
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    await env.DB.prepare("INSERT INTO sync_log (source, status, items) VALUES ('hardcover', 'ok', ?)").bind(books.length).run();
    return books.length;
  } catch (e) {
    await env.DB.prepare("INSERT INTO sync_log (source, status, detail) VALUES ('hardcover', 'error', ?)").bind((e as Error).message.slice(0, 500)).run();
    throw e;
  }
}

async function githubFile(env: Env, path: string): Promise<Response> {
  if (!env.GITHUB_TOKEN) return json({ error: 'GITHUB_TOKEN secret is not set' }, 500);
  if (!/^[\w./ -]+$/.test(path) || path.includes('..')) return json({ error: 'bad path' }, 400);
  const url = `https://api.github.com/repos/${env.LIBRARY_REPO}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github.raw', 'user-agent': 'oriz-books' } });
  if (!res.ok) return json({ error: `library HTTP ${res.status}` }, res.status === 404 ? 404 : 502);
  const type = path.endsWith('.pdf') ? 'application/pdf' : 'application/epub+zip';
  return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=3600' } });
}

async function githubPut(env: Env, path: string, bytes: ArrayBuffer, message: string) {
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN secret is not set');
  if (bytes.byteLength > 95 * 1024 * 1024) throw new Error('file over 95 MB: attach it to a Release in the library repo instead');
  let bin = ''; const u8 = new Uint8Array(bytes);
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  const res = await fetch(`https://api.github.com/repos/${env.LIBRARY_REPO}/contents/${path}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'oriz-books' },
    body: JSON.stringify({ message, content: btoa(bin) }),
  });
  if (!res.ok) throw new Error(`library upload HTTP ${res.status}`);
}

/** Resolve a legal source to a download URL. Throws for anything not allowed. */
async function resolveImport(body: { source: string; id?: string | number; url?: string }): Promise<string> {
  if (body.source === 'gutenberg') return gutenbergEpubUrl(Number(body.id));
  if (body.source === 'standardebooks') return standardEbooksEpubUrl(String(body.id));
  if (body.source === 'archive') {
    const id = String(body.id ?? '');
    if (!/^[\w.-]+$/.test(id)) throw new Error('bad archive id');
    const meta = (await (await fetch(`https://archive.org/metadata/${id}`)).json()) as { metadata?: Record<string, string>; files?: { name: string }[] };
    if (!meta.metadata || !isArchivePublicDomain(meta.metadata)) throw new Error('item is not marked public domain or open license');
    const f = meta.files?.find((x) => formatFromName(x.name) === 'epub') ?? meta.files?.find((x) => formatFromName(x.name) === 'pdf');
    if (!f) throw new Error('no EPUB or PDF in item');
    return `https://archive.org/download/${id}/${encodeURIComponent(f.name)}`;
  }
  if (body.source === 'user' && body.url) { classifyUrl(body.url); return body.url; }
  throw new Error('unknown source');
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname.replace(/^\/books/, '').replace(/\/+$/, '');
  const m = req.method;

  // Public reads.
  if (m === 'GET' && p === '/api/shelves') {
    const { results } = await env.DB.prepare(
      'SELECT b.id, b.title, b.authors, b.isbn13, b.cover_id, b.pages, s.shelf, s.started_at, s.finished_at, s.rating, (SELECT percent FROM progress WHERE book_id = b.id ORDER BY recorded_at DESC LIMIT 1) AS percent FROM books b JOIN shelves s ON s.book_id = b.id ORDER BY s.updated_at DESC',
    ).all();
    return json({ books: results });
  }
  if (m === 'GET' && p === '/api/health') return json({ ok: true });

  if (m === 'POST' && p === '/api/auth/session') return signInCheck(req, env);

  // Everything else is private.
  const denied = await requireOwner(req, env);
  if (denied) return denied;

  if (m === 'GET' && p === '/api/lookup') return json({ results: await searchOpenLibrary(url.searchParams.get('q') ?? '') });
  if (m === 'GET' && p === '/api/sync-log') return json({ log: (await env.DB.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 50').all()).results });
  if (m === 'POST' && p === '/api/sync/hardcover') return json({ items: await syncHardcover(env) });

  if (m === 'POST' && p === '/api/books') {
    const b = (await req.json()) as { title?: string; authors?: string; isbn13?: string; ol_key?: string; cover_id?: number; pages?: number; shelf?: string };
    if (!b.title) return json({ error: 'title required' }, 400);
    const row = await env.DB.prepare('INSERT INTO books (title, authors, isbn13, ol_key, cover_id, pages) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(b.title, b.authors ?? '', b.isbn13 ?? null, b.ol_key ?? null, b.cover_id ?? null, b.pages ?? null).first<{ id: number }>();
    await setShelf(env, row!.id, isShelf(b.shelf) ? b.shelf : 'want_to_read');
    return json({ id: row!.id }, 201);
  }

  const shelfM = /^\/api\/books\/(\d+)\/shelf$/.exec(p);
  if (m === 'PUT' && shelfM) {
    const b = (await req.json()) as { shelf?: unknown; rating?: number };
    if (!isShelf(b.shelf)) return json({ error: 'shelf must be want_to_read, reading or read' }, 400);
    return json(await setShelf(env, Number(shelfM[1]), b.shelf, b.rating));
  }

  const progM = /^\/api\/books\/(\d+)\/progress$/.exec(p);
  if (progM) {
    const id = Number(progM[1]);
    if (m === 'GET') return json(await env.DB.prepare('SELECT * FROM progress WHERE book_id = ? ORDER BY recorded_at DESC LIMIT 1').bind(id).first());
    if (m === 'POST') {
      const b = (await req.json()) as { percent?: number; locator?: string; page?: number; device?: string };
      const percent = Number(b.percent);
      const cur = await currentShelf(env, id);
      let next: Shelf;
      try { next = shelfForProgress(cur?.shelf ?? null, percent); } catch (e) { return json({ error: (e as Error).message }, 400); }
      await env.DB.prepare('INSERT INTO progress (book_id, device, locator, percent, page) VALUES (?, ?, ?, ?, ?)')
        .bind(id, (b.device ?? 'web').slice(0, 40), b.locator ?? null, percent, b.page ?? null).run();
      if (next !== cur?.shelf) await setShelf(env, id, next);
      return json({ shelf: next });
    }
  }

  const fileM = /^\/api\/books\/(\d+)\/file$/.exec(p);
  if (m === 'GET' && fileM) {
    const row = await env.DB.prepare('SELECT file_path FROM books WHERE id = ?').bind(Number(fileM[1])).first<{ file_path: string | null }>();
    if (!row?.file_path) return json({ error: 'no file for this book' }, 404);
    return githubFile(env, row.file_path);
  }

  const impM = /^\/api\/books\/(\d+)\/import$/.exec(p);
  if (m === 'POST' && impM) {
    const id = Number(impM[1]);
    const body = (await req.json()) as { source: string; id?: string | number; url?: string };
    let src: string;
    try { src = await resolveImport(body); } catch (e) { return json({ error: (e as Error).message }, 400); }
    const res = await fetch(src, { headers: { 'user-agent': 'oriz-books (personal library)' } });
    if (!res.ok) return json({ error: `download HTTP ${res.status}` }, 502);
    const ctype = res.headers.get('content-type') ?? '';
    const fmt = ctype.includes('pdf') ? 'pdf' : ctype.includes('epub') ? 'epub' : formatFromName(src) ?? 'epub';
    const path = `books/${id}.${fmt}`;
    await githubPut(env, path, await res.arrayBuffer(), `add book ${id} from ${body.source}`);
    await env.DB.prepare("UPDATE books SET file_path = ?, file_format = ?, source_url = ?, updated_at = datetime('now') WHERE id = ?").bind(path, fmt, src, id).run();
    return json({ file_path: path, format: fmt });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    // The site is served under /books for now; /api is accepted too so the Worker also works at a domain root.
    if (/^(\/books)?\/api(\/|$)/.test(url.pathname)) {
      try { return await api(req, env, url); } catch (e) { return json({ error: (e as Error).message }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(syncHardcover(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
