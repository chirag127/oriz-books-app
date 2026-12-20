import { describe, expect, it, vi } from 'vitest';
import { FIND_USER_BOOK, HARDCOVER_URL, INSERT_USER_BOOK, mapUserBook, pushShelf, UPDATE_USER_BOOK, type HcUserBook } from '../src/lib/hardcover';
import { matchKey, planHardcover, toMillis, winner, type SiteBook } from '../src/lib/sync';
import { pushOwnerChange, syncHardcover } from '../worker/sync';
import { fakeD1 } from './fake-d1';

const NOW = '2026-12-20T12:00:00.000Z';
const now = () => NOW;

const ub = (o: { id: number; book: number; title: string; author?: string; status: number; at: string | null; isbn?: string }): HcUserBook => ({
  id: o.id, status_id: o.status, rating: null, updated_at: o.at,
  book: { id: o.book, title: o.title, pages: 300, contributions: [{ author: { name: o.author ?? 'Ann Author' } }] },
  edition: { isbn_13: o.isbn ?? null, pages: 300 }, user_book_reads: [],
});
const site = (o: Partial<SiteBook> & { id: number; title: string }): SiteBook => ({
  authors: 'Ann Author', isbn13: null, ol_key: null, cover_id: null, hardcover_id: null, hc_user_book_id: null,
  shelf: 'want_to_read', started_at: null, finished_at: null, rating: null, updated_at: '2026-12-20T10:00:00.000Z', ...o,
});

/** Offline Hardcover: the library query returns `library`; mutations return the documented { id, error } envelope. */
function hcFetch(library: HcUserBook[], opts: { mutationError?: string; status?: number; existing?: number } = {}) {
  const calls: { query: string; variables: Record<string, unknown>; auth: string | null }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== HARDCOVER_URL) return new Response('unexpected', { status: 599 });
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query: body.query, variables: body.variables, auth: new Headers(init?.headers).get('authorization') });
    if (opts.status) return new Response('down', { status: opts.status });
    if (body.query.includes('OrizLibrary')) return Response.json({ data: { me: [{ user_books: body.variables.offset ? [] : library }] } });
    if (body.query.includes('OrizFindUserBook')) return Response.json({ data: { me: [{ user_books: opts.existing ? [{ id: opts.existing }] : [] }] } });
    const op = body.query.includes('update_user_book') ? 'update_user_book' : 'insert_user_book';
    return Response.json({ data: { [op]: { id: opts.mutationError ? null : (body.variables.id ?? 555), error: opts.mutationError ?? null } } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe('conflict rule', () => {
  it('reads SQLite, ISO and Hardcover timestamps', () => {
    expect(toMillis('2026-12-20 12:00:00')).toBe(Date.parse(NOW));
    expect(toMillis('2026-12-20T12:00:00.123456+00:00')).toBe(Date.parse('2026-12-20T12:00:00.123Z'));
    expect(toMillis(null)).toBe(0);
    expect(toMillis('junk')).toBe(0);
  });
  it('lets the newer write win and the site win a tie', () => {
    expect(winner('2026-12-20T10:00:00Z', '2026-12-20T11:00:00+00:00')).toBe('source');
    expect(winner('2026-12-20T11:00:00Z', '2026-12-20T10:00:00+00:00')).toBe('site');
    expect(winner('2026-12-20 11:00:00', '2026-12-20T11:00:00.000000+00:00')).toBe('site');
    expect(winner('2026-12-20T11:00:00Z', null)).toBe('site');
    expect(winner(null, null)).toBe('site');
  });
  it('matches titles and authors loosely', () => {
    expect(matchKey("Harry Potter and the Philosopher's Stone", 'J. K. Rowling')).toBe(matchKey("Harry Potter and the Philosopher's Stone: Illustrated", 'J.K. Rowling'));
    expect(matchKey('Dune', 'Frank Herbert')).not.toBe(matchKey('Dune Messiah', 'Frank Herbert'));
  });
});

describe('hardcover plan', () => {
  it('inserts new books, pulls newer Hardcover shelves and pushes newer or tied site shelves', () => {
    const s = [
      site({ id: 1, title: 'A', hardcover_id: 11, hc_user_book_id: 101, shelf: 'want_to_read' }),
      site({ id: 2, title: 'B', hardcover_id: 12, hc_user_book_id: 102, shelf: 'read' }),
      site({ id: 3, title: 'C', hardcover_id: 13, hc_user_book_id: 103, shelf: 'reading', updated_at: '2026-12-20 11:00:00' }),
      site({ id: 4, title: 'D', hardcover_id: 14, hc_user_book_id: 104, shelf: 'reading' }),
    ];
    const hc = [
      ub({ id: 101, book: 11, title: 'A', status: 3, at: '2026-12-20T11:00:00+00:00' }),
      ub({ id: 102, book: 12, title: 'B', status: 1, at: '2026-12-20T09:00:00+00:00' }),
      ub({ id: 103, book: 13, title: 'C', status: 1, at: '2026-12-20T11:00:00.000000+00:00' }),
      ub({ id: 104, book: 14, title: 'D', status: 4, at: '2026-12-20T11:00:00+00:00' }),
      ub({ id: 105, book: 15, title: 'E', status: 2, at: '2026-12-20T11:00:00+00:00' }),
    ].map((u) => mapUserBook(u)!);
    const p = planHardcover(s, hc);
    expect(p.inserts.map((b) => b.title)).toEqual(['E']);
    expect(p.pulls.map((x) => [x.id, x.old, x.book.shelf])).toEqual([[1, 'want_to_read', 'read']]);
    expect(p.pushes.map((x) => [x.id, x.userBookId, x.from, x.to])).toEqual([[2, 102, 'want_to_read', 'read'], [3, 103, 'want_to_read', 'reading']]);
    expect(p.links).toEqual([]);
  });
  it('links site books to Hardcover by ISBN, then by title and author, instead of adding copies', () => {
    const s = [
      site({ id: 1, title: 'Dune', authors: 'Frank Herbert', isbn13: '9780441013593' }),
      site({ id: 2, title: "Harry Potter and the Philosopher's Stone", authors: 'J. K. Rowling', ol_key: '/works/OL82563W' }),
    ];
    const hc = [
      ub({ id: 201, book: 21, title: 'Dune (Deluxe)', author: 'Frank Herbert', status: 1, at: null, isbn: '9780441013593' }),
      ub({ id: 202, book: 22, title: "Harry Potter and the Philosopher's Stone", author: 'J.K. Rowling', status: 1, at: null }),
    ].map((u) => mapUserBook(u)!);
    const p = planHardcover(s, hc);
    expect(p.inserts).toEqual([]);
    expect(p.links.map((l) => [l.id, l.book.hardcover_id, l.book.user_book_id])).toEqual([[1, 21, 201], [2, 22, 202]]);
    expect(p.pulls).toEqual([]);
    expect(p.pushes).toEqual([]);
  });
});

describe('hardcover mutations', () => {
  it('update_user_book sends the library entry id and the status id', async () => {
    const { fn, calls } = hcFetch([]);
    await expect(pushShelf('tok', { userBookId: 7, bookId: 99, shelf: 'read' }, fn)).resolves.toEqual({ userBookId: 7 });
    expect(calls).toEqual([{ query: UPDATE_USER_BOOK, variables: { id: 7, object: { status_id: 3 } }, auth: 'Bearer tok' }]);
    expect(UPDATE_USER_BOOK).toContain('mutation OrizUpdateUserBook($id: Int!, $object: UserBookUpdateInput!)');
    expect(UPDATE_USER_BOOK).toContain('update_user_book(id: $id, object: $object)');
  });
  it('insert_user_book sends the book id and the status id when there is no library entry', async () => {
    const { fn, calls } = hcFetch([]);
    await expect(pushShelf('Bearer tok', { userBookId: null, bookId: 99, shelf: 'want_to_read' }, fn)).resolves.toEqual({ userBookId: 555 });
    expect(calls).toEqual([
      { query: FIND_USER_BOOK, variables: { bookId: 99 }, auth: 'Bearer tok' },
      { query: INSERT_USER_BOOK, variables: { object: { book_id: 99, status_id: 1 } }, auth: 'Bearer tok' },
    ]);
    expect(FIND_USER_BOOK).toContain('user_books(where: {book_id: {_eq: $bookId}}, limit: 1)');
    expect(INSERT_USER_BOOK).toContain('mutation OrizInsertUserBook($object: UserBookCreateInput!)');
    expect(INSERT_USER_BOOK).toContain('insert_user_book(object: $object)');
  });
  it('updates the existing library entry instead of adding a second one', async () => {
    const { fn, calls } = hcFetch([], { existing: 321 });
    await expect(pushShelf('tok', { userBookId: null, bookId: 99, shelf: 'reading' }, fn)).resolves.toEqual({ userBookId: 321 });
    expect(calls.map((c) => c.query)).toEqual([FIND_USER_BOOK, UPDATE_USER_BOOK]);
    expect(calls[1]!.variables).toEqual({ id: 321, object: { status_id: 2 } });
  });
  it('throws on the error envelope and on HTTP errors', async () => {
    await expect(pushShelf('tok', { userBookId: 7, bookId: 99, shelf: 'reading' }, hcFetch([], { mutationError: 'not yours' }).fn)).rejects.toThrow('Hardcover: not yours');
    await expect(pushShelf('tok', { userBookId: 7, bookId: 99, shelf: 'reading' }, hcFetch([], { status: 429 }).fn)).rejects.toThrow('Hardcover HTTP 429');
  });
});

describe('hardcover sync with D1', () => {
  function seed() {
    const f = fakeD1();
    f.db.exec(`INSERT INTO books (id, title, authors, hardcover_id, hc_user_book_id) VALUES (1, 'A', 'Ann Author', 11, 101), (2, 'B', 'Ann Author', 12, 102);
      INSERT INTO shelves (book_id, shelf, updated_at) VALUES (1, 'want_to_read', '2026-12-20T10:00:00.000Z'), (2, 'read', '2026-12-20T10:00:00.000Z');`);
    return f;
  }
  const library = [
    ub({ id: 101, book: 11, title: 'A', status: 3, at: '2026-12-20T11:00:00+00:00' }),
    ub({ id: 102, book: 12, title: 'B', status: 1, at: '2026-12-20T09:00:00+00:00' }),
    ub({ id: 105, book: 15, title: 'E', status: 2, at: '2026-12-20T11:30:00+00:00' }),
  ];

  it('applies pulls, pushes site wins and writes one sync_log row per change', async () => {
    const f = seed();
    const { fn, calls } = hcFetch(library);
    const r = await syncHardcover({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: fn, now, log: () => {} });
    expect(r).toMatchObject({ source: 'hardcover', status: 'ok', items: 3, changes: 2, pushed: 1 });
    expect(f.rows('SELECT b.title, s.shelf FROM books b JOIN shelves s ON s.book_id = b.id ORDER BY b.id')).toEqual([
      { title: 'A', shelf: 'read' }, { title: 'B', shelf: 'read' }, { title: 'E', shelf: 'reading' },
    ]);
    expect(f.rows('SELECT source, status, direction, book_id, old_shelf, new_shelf, ran_at FROM sync_log WHERE direction IS NOT NULL ORDER BY id')).toEqual([
      { source: 'hardcover', status: 'ok', direction: 'pull', book_id: 3, old_shelf: null, new_shelf: 'reading', ran_at: NOW },
      { source: 'hardcover', status: 'ok', direction: 'pull', book_id: 1, old_shelf: 'want_to_read', new_shelf: 'read', ran_at: NOW },
      { source: 'hardcover', status: 'ok', direction: 'push', book_id: 2, old_shelf: 'want_to_read', new_shelf: 'read', ran_at: NOW },
    ]);
    expect(f.rows('SELECT source, status, items FROM sync_log WHERE direction IS NULL')).toEqual([{ source: 'hardcover', status: 'ok', items: 3 }]);
    expect(calls.filter((c) => c.query === UPDATE_USER_BOOK).map((c) => c.variables)).toEqual([{ id: 102, object: { status_id: 3 } }]);
    expect(f.rows('SELECT hc_user_book_id FROM books WHERE id = 3')).toEqual([{ hc_user_book_id: 105 }]);
  });
  it('is a no-op on the second run', async () => {
    const f = seed();
    await syncHardcover({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: hcFetch(library).fn, now, log: () => {} });
    // After the push Hardcover reports B as read with a newer time.
    const after = library.map((u) => (u.id === 102 ? { ...u, status_id: 3, updated_at: '2026-12-20T12:00:01+00:00' } : u));
    const { fn, calls } = hcFetch(after);
    const r = await syncHardcover({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: fn, now, log: () => {} });
    expect(r).toMatchObject({ status: 'ok', changes: 0, pushed: 0 });
    expect(calls.filter((c) => c.query !== calls[0]!.query)).toEqual([]);
  });
  it('logs a failed push as an error row and reports the run as failed', async () => {
    const f = seed();
    const r = await syncHardcover({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: hcFetch(library, { mutationError: 'not allowed' }).fn, now, log: () => {} });
    expect(r.status).toBe('error');
    expect(r.detail).toContain('not allowed');
    expect(f.rows("SELECT status, book_id, detail FROM sync_log WHERE direction = 'push'")).toEqual([{ status: 'error', book_id: 2, detail: 'Hardcover: not allowed' }]);
  });
  it('logs an error row when Hardcover is down, and skips when the token is unset', async () => {
    const f = seed();
    const r = await syncHardcover({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: hcFetch(library, { status: 500 }).fn, now, log: () => {} });
    expect(r).toMatchObject({ status: 'error', detail: 'Hardcover HTTP 500' });
    expect(f.rows('SELECT source, status, detail FROM sync_log')).toEqual([{ source: 'hardcover', status: 'error', detail: 'Hardcover HTTP 500' }]);
    const log = vi.fn();
    expect(await syncHardcover({ DB: f.d1 }, { fetcher: hcFetch(library).fn, now, log })).toMatchObject({ status: 'skipped' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('HARDCOVER_TOKEN'));
  });
});

describe('owner shelf change push', () => {
  it('pushes a linked book to Hardcover and logs it', async () => {
    const f = fakeD1();
    const { fn, calls } = hcFetch([]);
    const r = await pushOwnerChange({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: fn, now }, { id: 5, hardcover_id: 99, hc_user_book_id: null }, 'want_to_read', 'reading');
    expect(r).toEqual({ status: 'ok' });
    expect(calls.map((c) => c.variables)).toEqual([{ bookId: 99 }, { object: { book_id: 99, status_id: 2 } }]);
    expect(f.rows('SELECT source, status, direction, book_id, old_shelf, new_shelf, ran_at FROM sync_log')).toEqual([
      { source: 'hardcover', status: 'ok', direction: 'push', book_id: 5, old_shelf: 'want_to_read', new_shelf: 'reading', ran_at: NOW },
    ]);
  });
  it('keeps an unlinked book on the site and still logs the change', async () => {
    const f = fakeD1();
    const { fn, calls } = hcFetch([]);
    const r = await pushOwnerChange({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: fn, now }, { id: 6, hardcover_id: null, hc_user_book_id: null }, null, 'read');
    expect(r.status).toBe('local');
    expect(calls).toEqual([]);
    expect(f.rows('SELECT source, direction, book_id, old_shelf, new_shelf FROM sync_log')).toEqual([{ source: 'site', direction: null, book_id: 6, old_shelf: null, new_shelf: 'read' }]);
  });
  it('returns the Hardcover error without throwing', async () => {
    const f = fakeD1();
    const r = await pushOwnerChange({ DB: f.d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: hcFetch([], { mutationError: 'nope' }).fn, now }, { id: 5, hardcover_id: 99, hc_user_book_id: 7 }, 'read', 'reading');
    expect(r).toEqual({ status: 'error', detail: 'Hardcover: nope' });
    expect(f.rows('SELECT status FROM sync_log')).toEqual([{ status: 'error' }]);
  });
});
