import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../worker/index';
import { fakeD1 } from './fake-d1';

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); })); });
afterEach(() => { vi.unstubAllGlobals(); });

function fixture() {
  const f = fakeD1();
  const env = { DB: f.d1, DEV_SKIP_AUTH: '1', ASSETS: { fetch: async () => new Response('asset') } } as unknown as Env;
  const send = (path: string, body: unknown, method = 'POST') => worker.fetch(new Request(`http://localhost/books/api/${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env);
  return { ...f, send };
}

describe('book creation transaction', () => {
  it('rolls back the book when its shelf cannot be written', async () => {
    const f = fixture();
    f.db.exec("CREATE TRIGGER reject_shelf BEFORE INSERT ON shelves BEGIN SELECT RAISE(ABORT, 'synthetic shelf failure'); END;");
    expect((await f.send('books', { title: 'Synthetic book' })).status).toBe(500);
    expect(f.rows('SELECT title FROM books')).toEqual([]);
    expect(f.rows('SELECT * FROM sync_log')).toEqual([]);
    f.db.close();
  });
  it('rolls back both book and shelf when the local change log fails', async () => {
    const f = fixture();
    f.db.exec("CREATE TRIGGER reject_log BEFORE INSERT ON sync_log BEGIN SELECT RAISE(ABORT, 'synthetic log failure'); END;");
    expect((await f.send('books', { title: 'Synthetic book' })).status).toBe(500);
    expect(f.rows('SELECT title FROM books')).toEqual([]);
    expect(f.rows('SELECT * FROM shelves')).toEqual([]);
    f.db.close();
  });
  it('returns the inserted id with its shelf and one local change log', async () => {
    const f = fixture();
    f.db.exec("INSERT INTO books (id, title) VALUES (41, 'Existing book');");
    const response = await f.send('books', { title: 'Synthetic book', shelf: 'reading' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 42 });
    expect(f.rows('SELECT book_id, shelf FROM shelves')).toEqual([{ book_id: 42, shelf: 'reading' }]);
    expect(f.rows('SELECT source, book_id, old_shelf, new_shelf FROM sync_log')).toEqual([{ source: 'site', book_id: 42, old_shelf: null, new_shelf: 'reading' }]);
    f.db.close();
  });
});

describe('private write input', () => {
  it.each([null, [], { title: 42 }, { title: {} }, { title: '   ' }, { title: 'Book', authors: [] }, { title: 'Book', pages: {} }, { title: 'Book', shelf: 'unknown' }])('rejects invalid creation input without persisting it: %j', async (body) => {
    const f = fixture();
    expect((await f.send('books', body)).status).toBe(400);
    expect(f.rows('SELECT * FROM books')).toEqual([]);
    f.db.close();
  });
  it.each([null, [], { shelf: 'reading', rating: {} }])('rejects invalid shelf input: %j', async (body) => {
    const f = fixture();
    expect((await f.send('books/1/shelf', body, 'PUT')).status).toBe(400);
    f.db.close();
  });
});
