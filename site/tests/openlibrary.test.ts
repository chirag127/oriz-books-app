import { describe, expect, it, vi } from 'vitest';
import { fetchReadingLogs, olLoggedAt, parseReadingLog } from '../src/lib/openlibrary';
import { syncOpenLibrary } from '../worker/sync';
import { fakeD1 } from './fake-d1';

const NOW = '2026-12-20T12:00:00.000Z';
// Shape of https://openlibrary.org/people/<user>/books/<shelf>.json, checked live on 2026-12-20.
const entry = (key: string, title: string, author: string, cover: number | null, logged: string) => ({
  work: { title, key, author_keys: ['/authors/OL1A'], author_names: [author], first_publish_year: 2000, cover_id: cover, edition_key: ['OL1M'] },
  logged_edition: '/books/OL1M',
  logged_date: logged,
});
const page = (entries: unknown[]) => ({ page: 1, numFound: entries.length, reading_log_entries: entries });

const lists: Record<string, unknown[]> = {
  'want-to-read': [entry('/works/OL82563W', "Harry Potter and the Philosopher's Stone", 'J. K. Rowling', 15155833, '2026/12/20, 03:04:19')],
  'currently-reading': [],
  'already-read': [
    entry('/works/OL17930368W', 'Atomic Habits', 'James Clear', 12539702, '2026/12/20, 03:04:14'),
    entry('/works/OL22167488W', "Let's Talk Money", 'Monika Halan', 10448525, '2026/12/20, 03:04:17'),
  ],
};
function olFetch() {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const m = /^https:\/\/openlibrary\.org\/people\/singhal127\/books\/([a-z-]+)\.json\?page=(\d+)$/.exec(url);
    if (!m) return new Response('unexpected', { status: 599 });
    return Response.json(m[2] === '1' ? page(lists[m[1]!] ?? []) : page([]));
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe('open library parse', () => {
  it('maps reading log entries', () => {
    expect(parseReadingLog(page(lists['want-to-read']!), 'want_to_read')).toEqual({
      numFound: 1,
      entries: [{ ol_key: '/works/OL82563W', title: "Harry Potter and the Philosopher's Stone", authors: 'J. K. Rowling', cover_id: 15155833, shelf: 'want_to_read', logged_at: '2026-12-20T03:04:19.000Z' }],
    });
  });
  it('skips entries with no work and rejects other shapes', () => {
    expect(parseReadingLog({ numFound: 2, reading_log_entries: [{ work: null }, { work: { title: '', key: '/works/OL1W' } }] }, 'read').entries).toEqual([]);
    expect(() => parseReadingLog({ docs: [] }, 'read')).toThrow('unexpected reading log shape');
  });
  it('reads the logged date', () => {
    expect(olLoggedAt('2026/12/20, 03:04:19')).toBe('2026-12-20T03:04:19.000Z');
    expect(olLoggedAt('yesterday')).toBeNull();
  });
});

describe('open library fetch', () => {
  it('reads the three public lists with plain GETs and no login', async () => {
    const { fn, calls } = olFetch();
    const all = await fetchReadingLogs('singhal127', fn);
    expect(all.map((e) => [e.title, e.shelf])).toEqual([
      ["Harry Potter and the Philosopher's Stone", 'want_to_read'], ['Atomic Habits', 'read'], ["Let's Talk Money", 'read'],
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      'https://openlibrary.org/people/singhal127/books/want-to-read.json?page=1',
      'https://openlibrary.org/people/singhal127/books/currently-reading.json?page=1',
      'https://openlibrary.org/people/singhal127/books/already-read.json?page=1',
    ]);
    for (const c of calls) {
      expect(c.init?.method ?? 'GET').toBe('GET');
      expect(c.init?.body).toBeUndefined();
      const h = new Headers(c.init?.headers);
      expect(h.get('authorization')).toBeNull();
      expect(h.get('cookie')).toBeNull();
    }
  });
  it('rejects a bad username', async () => {
    await expect(fetchReadingLogs('../x', olFetch().fn)).rejects.toThrow('OPENLIBRARY_USER');
  });
});

describe('open library merge', () => {
  it('adds new books, never changes a site shelf and logs each addition', async () => {
    const f = fakeD1();
    f.db.exec(`INSERT INTO books (id, title, authors) VALUES (1, 'Atomic Habits', 'James Clear');
      INSERT INTO shelves (book_id, shelf, updated_at) VALUES (1, 'reading', '2020-01-01T00:00:00.000Z');`);
    const { fn, calls } = olFetch();
    const r = await syncOpenLibrary({ DB: f.d1, OPENLIBRARY_USER: 'singhal127' }, { fetcher: fn, now: () => NOW, log: () => {} });
    expect(r).toMatchObject({ source: 'openlibrary', status: 'ok', items: 3, changes: 2 });
    expect(f.rows('SELECT b.title, b.ol_key, b.cover_id, s.shelf, s.started_at, s.finished_at FROM books b JOIN shelves s ON s.book_id = b.id ORDER BY b.id')).toEqual([
      { title: 'Atomic Habits', ol_key: '/works/OL17930368W', cover_id: 12539702, shelf: 'reading', started_at: null, finished_at: null },
      { title: "Harry Potter and the Philosopher's Stone", ol_key: '/works/OL82563W', cover_id: 15155833, shelf: 'want_to_read', started_at: null, finished_at: null },
      { title: "Let's Talk Money", ol_key: '/works/OL22167488W', cover_id: 10448525, shelf: 'read', started_at: null, finished_at: '2026-12-20' },
    ]);
    expect(f.rows('SELECT source, direction, book_id, old_shelf, new_shelf FROM sync_log WHERE direction IS NOT NULL ORDER BY id')).toEqual([
      { source: 'openlibrary', direction: 'pull', book_id: 2, old_shelf: null, new_shelf: 'want_to_read' },
      { source: 'openlibrary', direction: 'pull', book_id: 3, old_shelf: null, new_shelf: 'read' },
    ]);
    expect(calls.every((c) => (c.init?.method ?? 'GET') === 'GET')).toBe(true);
    // A second run adds nothing.
    const again = await syncOpenLibrary({ DB: f.d1, OPENLIBRARY_USER: 'singhal127' }, { fetcher: olFetch().fn, now: () => NOW, log: () => {} });
    expect(again).toMatchObject({ status: 'ok', changes: 0 });
  });
  it('skips when OPENLIBRARY_USER is unset', async () => {
    const f = fakeD1();
    const { fn, calls } = olFetch();
    expect(await syncOpenLibrary({ DB: f.d1 }, { fetcher: fn, now: () => NOW, log: () => {} })).toMatchObject({ status: 'skipped' });
    expect(calls).toEqual([]);
  });
});
