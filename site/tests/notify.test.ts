import { describe, expect, it, vi } from 'vitest';
import { HARDCOVER_URL } from '../src/lib/hardcover';
import { notifierFromEnv, TELEGRAM_API } from '../src/lib/notify';
import { cron } from '../worker/sync';
import { fakeD1 } from './fake-d1';

const TOKEN = 'SECRET-TOKEN-123';
const CHAT = '42';
const SEND_URL = `${TELEGRAM_API}/bot${TOKEN}/sendMessage`;

function fetcher(opts: { telegram?: Response | Error; hardcover?: Response } = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === SEND_URL) {
      if (opts.telegram instanceof Error) throw opts.telegram;
      return opts.telegram ?? Response.json({ ok: true, result: { message_id: 1 } });
    }
    if (url === HARDCOVER_URL) return opts.hardcover ?? Response.json({ data: { me: [{ user_books: [] }] } });
    if (url.startsWith('https://openlibrary.org/')) return Response.json({ page: 1, numFound: 0, reading_log_entries: [] });
    return new Response('unexpected', { status: 599 });
  });
  return { fn: fn as unknown as typeof fetch, calls, telegram: () => calls.filter((c) => c.url === SEND_URL) };
}

describe('notify', () => {
  it('skips and logs when a Telegram secret is unset', async () => {
    const f = fetcher();
    const log = vi.fn();
    for (const env of [{}, { TELEGRAM_BOT_TOKEN: TOKEN }, { TELEGRAM_CHAT_ID: CHAT }, { TELEGRAM_BOT_TOKEN: ' ', TELEGRAM_CHAT_ID: CHAT }]) {
      expect(await notifierFromEnv(env, { fetcher: f.fn, log }).send('x')).toBe('skipped');
    }
    expect(f.calls).toEqual([]);
    expect(log).toHaveBeenCalledTimes(4);
    expect(log.mock.calls.flat().join(' ')).not.toContain(TOKEN);
  });
  it('sends one sendMessage call with the chat id and text', async () => {
    const f = fetcher();
    expect(await notifierFromEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT }, { fetcher: f.fn, log: () => {} }).send('hello')).toBe('sent');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.init?.method).toBe('POST');
    expect(new Headers(f.calls[0]!.init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({ chat_id: CHAT, text: 'hello' });
  });
  it('cuts text to the 4096 character limit', async () => {
    const f = fetcher();
    await notifierFromEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT }, { fetcher: f.fn, log: () => {} }).send('x'.repeat(5000));
    expect(JSON.parse(String(f.calls[0]!.init?.body)).text).toHaveLength(4096);
  });
  it('reports a failure without throwing and never logs the token', async () => {
    const log = vi.fn();
    const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT };
    const bad = fetcher({ telegram: Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 }) });
    expect(await notifierFromEnv(env, { fetcher: bad.fn, log }).send('x')).toBe('failed');
    const down = fetcher({ telegram: new TypeError(`fetch failed for ${SEND_URL}`) });
    expect(await notifierFromEnv(env, { fetcher: down.fn, log }).send('x')).toBe('failed');
    const text = log.mock.calls.flat().join(' ');
    expect(text).toContain('telegram HTTP 401: Unauthorized');
    expect(text).not.toContain(TOKEN);
  });
});

describe('cron alerts', () => {
  const env = (db: D1Database, extra: Record<string, string> = {}) => ({ DB: db, HARDCOVER_TOKEN: 'tok', OPENLIBRARY_USER: 'singhal127', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT, ...extra });
  const deps = (fn: typeof fetch) => ({ fetcher: fn, now: () => '2026-12-20T12:00:00.000Z', log: () => {} });

  it('sends one short message when the sync fails', async () => {
    const f = fetcher({ hardcover: new Response('down', { status: 500 }) });
    await cron(env(fakeD1().d1), deps(f.fn));
    expect(f.telegram()).toHaveLength(1);
    const text = JSON.parse(String(f.telegram()[0]!.init?.body)).text as string;
    expect(text).toContain('hardcover: Hardcover HTTP 500');
    expect(text.length).toBeLessThanOrEqual(500);
  });
  it('sends nothing when the sync works', async () => {
    const f = fetcher();
    const r = await cron(env(fakeD1().d1), deps(f.fn));
    expect(r?.map((x) => x.status)).toEqual(['ok', 'ok']);
    expect(f.telegram()).toEqual([]);
  });
  it('sends one message when the cron run throws', async () => {
    const f = fetcher();
    const broken = { prepare() { throw new Error('D1 is down'); }, batch() { throw new Error('D1 is down'); } } as unknown as D1Database;
    await expect(cron(env(broken), deps(f.fn))).resolves.toBeNull();
    expect(f.telegram()).toHaveLength(1);
    expect(JSON.parse(String(f.telegram()[0]!.init?.body)).text).toContain('D1 is down');
  });
  it('skips the message and logs when Telegram is not set up', async () => {
    const f = fetcher({ hardcover: new Response('down', { status: 500 }) });
    const log = vi.fn();
    await cron({ DB: fakeD1().d1, HARDCOVER_TOKEN: 'tok' }, { fetcher: f.fn, now: () => '2026-12-20T12:00:00.000Z', log });
    expect(f.telegram()).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('notify: skipped'));
  });
});
