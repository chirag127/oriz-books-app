import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFirebaseKeyCache, isOwner, SECURETOKEN_JWKS_URL, verifyFirebaseIdToken } from '../src/lib/firebase-token';
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from '../src/lib/turnstile';
import worker, { type Env } from '../worker/index';
import { fakeD1 } from './fake-d1';

const PROJECT = 'demo-books';
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const gen = () =>
  crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

let good: CryptoKeyPair;
let evil: CryptoKeyPair;
let jwk: JsonWebKey;
beforeAll(async () => {
  good = await gen();
  evil = await gen();
  jwk = { ...(await crypto.subtle.exportKey('jwk', good.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' } as JsonWebKey;
});

const claims = (over: Record<string, unknown> = {}) => ({
  iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'owner-uid', iat: now - 10, auth_time: now - 10, exp: now + 3600,
  email: 'owner@example.com', email_verified: true, ...over,
});
async function token(c: Record<string, unknown>, opts: { kid?: string; key?: CryptoKey } = {}) {
  const data = `${enc({ alg: 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' })}.${enc(c)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', opts.key ?? good.privateKey, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(sig).toString('base64url')}`;
}

// Cloudflare's documented Turnstile test values (developers.cloudflare.com/turnstile/troubleshooting/testing/).
const PASS_SECRET = '1x0000000000000000000000000000000AA';
const FAIL_SECRET = '2x0000000000000000000000000000000AA';
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
// Offline stand-in for Google's key endpoint and for siteverify, following the documented test-key behavior.
const jwksFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === SECURETOKEN_JWKS_URL) {
    return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'cache-control': 'public, max-age=3600' } });
  }
  if (String(input) === TURNSTILE_VERIFY_URL) {
    const f = new URLSearchParams(String(init?.body ?? ''));
    const ok = f.get('secret') === PASS_SECRET && f.get('response') === DUMMY_TOKEN;
    return Response.json({ success: ok, 'error-codes': ok ? [] : ['invalid-input-response'] });
  }
  return new Response('unexpected fetch', { status: 599 });
});

beforeEach(() => { clearFirebaseKeyCache(); jwksFetch.mockClear(); vi.stubGlobal('fetch', jwksFetch); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('firebase id token', () => {
  it('accepts a valid token and returns its claims', async () => {
    await expect(verifyFirebaseIdToken(await token(claims()), PROJECT)).resolves.toMatchObject({ sub: 'owner-uid', email: 'owner@example.com' });
  });
  it('rejects missing, malformed, wrong key, unknown key, issuer, audience, expired, future', async () => {
    await expect(verifyFirebaseIdToken(null, PROJECT)).rejects.toThrow('missing token');
    await expect(verifyFirebaseIdToken('abc.def', PROJECT)).rejects.toThrow('malformed token');
    await expect(verifyFirebaseIdToken('a.b.c', PROJECT)).rejects.toThrow('malformed token');
    await expect(verifyFirebaseIdToken(await token(claims(), { key: evil.privateKey }), PROJECT)).rejects.toThrow('bad signature');
    await expect(verifyFirebaseIdToken(await token(claims(), { kid: 'k2' }), PROJECT)).rejects.toThrow('unknown key');
    await expect(verifyFirebaseIdToken(await token(claims({ iss: 'https://securetoken.google.com/other' })), PROJECT)).rejects.toThrow('bad issuer');
    await expect(verifyFirebaseIdToken(await token(claims({ aud: 'other' })), PROJECT)).rejects.toThrow('bad audience');
    await expect(verifyFirebaseIdToken(await token(claims({ exp: now - 1 })), PROJECT)).rejects.toThrow('expired');
    await expect(verifyFirebaseIdToken(await token(claims({ iat: now + 600 })), PROJECT)).rejects.toThrow('issued in the future');
    await expect(verifyFirebaseIdToken(await token(claims({ sub: '' })), PROJECT)).rejects.toThrow('bad subject');
  });
  it('rejects a tampered payload', async () => {
    const [h, , s] = (await token(claims())).split('.');
    await expect(verifyFirebaseIdToken(`${h}.${enc(claims({ email: 'x@example.com' }))}.${s}`, PROJECT)).rejects.toThrow('bad signature');
  });
  it('caches Google keys', async () => {
    await verifyFirebaseIdToken(await token(claims()), PROJECT);
    await verifyFirebaseIdToken(await token(claims()), PROJECT);
    expect(jwksFetch).toHaveBeenCalledTimes(1);
  });
});

describe('owner check', () => {
  const c = claims() as Parameters<typeof isOwner>[0];
  it('matches email (case-insensitive, verified only) and uid', () => {
    expect(isOwner(c, { email: 'Owner@Example.com' })).toBe(true);
    expect(isOwner({ ...c, email_verified: false }, { email: 'owner@example.com' })).toBe(false);
    expect(isOwner(c, { uid: 'owner-uid' })).toBe(true);
    expect(isOwner(c, { uid: 'someone-else' })).toBe(false);
    expect(isOwner(c, { email: 'owner@example.com', uid: 'someone-else' })).toBe(false);
  });
  it('fails closed when no owner is configured', () => {
    expect(isOwner(c, {})).toBe(false);
    expect(isOwner(c, { email: ' ', uid: '' })).toBe(false);
  });
});

describe('worker private routes', () => {
  const stmt = { bind() { return stmt; }, all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) };
  const baseEnv = {
    ASSETS: { fetch: async () => new Response('asset') }, DB: { prepare: () => stmt },
    FIREBASE_PROJECT_ID: PROJECT, OWNER_EMAIL: 'owner@example.com',
  };
  const call = (path: string, headers: Record<string, string> = {}, env: Record<string, unknown> = baseEnv) =>
    worker.fetch(new Request(`https://books.oriz.in${path}`, { headers }), env as unknown as Env);
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  it('serves public reads without a token at the root path', async () => {
    expect((await call('/api/shelves')).status).toBe(200);
    expect((await call('/api/health')).status).toBe(200);
  });
  it('sends non-API paths to the assets layer', async () => {
    expect(await (await call('/reading/')).text()).toBe('asset');
  });
  it('returns 401 with no token', async () => {
    expect((await call('/api/sync-log')).status).toBe(401);
  });
  it('returns 401 for a bad token', async () => {
    expect((await call('/api/sync-log', bearer('not-a-token'))).status).toBe(401);
    expect((await call('/api/sync-log', bearer(await token(claims(), { key: evil.privateKey })))).status).toBe(401);
    expect((await call('/api/sync-log', bearer(await token(claims({ aud: 'other' }))))).status).toBe(401);
    expect((await call('/api/sync-log', { authorization: 'Basic abc' })).status).toBe(401);
  });
  it('returns 403 for a valid token of another user', async () => {
    const other = await token(claims({ sub: 'other-uid', email: 'other@example.com' }));
    expect((await call('/api/sync-log', bearer(other))).status).toBe(403);
    expect((await call('/api/sync-log', bearer(await token(claims({ email_verified: false }))))).status).toBe(403);
  });
  it('returns 403 when no owner is configured', async () => {
    const env = { ...baseEnv, OWNER_EMAIL: undefined };
    expect((await call('/api/sync-log', bearer(await token(claims())), env)).status).toBe(403);
  });
  it('lets the owner in by email or uid', async () => {
    expect((await call('/api/sync-log', bearer(await token(claims())))).status).toBe(200);
    const env = { ...baseEnv, OWNER_EMAIL: undefined, OWNER_UID: 'owner-uid' };
    expect((await call('/api/sync-log', bearer(await token(claims())), env)).status).toBe(200);
  });
  it('ignores the old Cloudflare Access header', async () => {
    expect((await call('/api/sync-log', { 'cf-access-jwt-assertion': await token(claims()) })).status).toBe(401);
  });
});

describe('private shelf writes', () => {
  const seed = () => {
    const f = fakeD1();
    f.db.exec(`INSERT INTO books (id, title, authors) VALUES (1, 'A', 'Ann Author');
      INSERT INTO shelves (book_id, shelf, updated_at) VALUES (1, 'want_to_read', '2026-12-01T00:00:00.000Z');`);
    return f;
  };
  const env = (f: ReturnType<typeof fakeD1>) => ({
    ASSETS: { fetch: async () => new Response('asset') }, DB: f.d1, FIREBASE_PROJECT_ID: PROJECT, OWNER_EMAIL: 'owner@example.com',
  }) as unknown as Env;
  const send = (f: ReturnType<typeof fakeD1>, method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    worker.fetch(new Request(`https://oriz.in${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    }), env(f));
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  it('needs the owner token to move a book, and logs the change', async () => {
    const f = seed();
    expect((await send(f, 'PUT', '/books/api/books/1/shelf', {}, { shelf: 'reading' })).status).toBe(401);
    expect((await send(f, 'PUT', '/books/api/books/1/shelf', bearer('junk'), { shelf: 'reading' })).status).toBe(401);
    const other = await token(claims({ sub: 'other-uid', email: 'other@example.com' }));
    expect((await send(f, 'PUT', '/books/api/books/1/shelf', bearer(other), { shelf: 'reading' })).status).toBe(403);
    expect(f.rows('SELECT shelf FROM shelves')).toEqual([{ shelf: 'want_to_read' }]);
    expect(f.rows('SELECT * FROM sync_log')).toEqual([]);

    const ok = await send(f, 'PUT', '/books/api/books/1/shelf/', bearer(await token(claims())), { shelf: 'reading' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ shelf: 'reading', sync: { status: 'local' } });
    expect(f.rows('SELECT shelf FROM shelves')).toEqual([{ shelf: 'reading' }]);
    expect(f.rows('SELECT source, book_id, old_shelf, new_shelf FROM sync_log')).toEqual([{ source: 'site', book_id: 1, old_shelf: 'want_to_read', new_shelf: 'reading' }]);
  });
  it('rejects a bad shelf and an unknown book', async () => {
    const f = seed();
    const t = bearer(await token(claims()));
    expect((await send(f, 'PUT', '/books/api/books/1/shelf', t, { shelf: 'dnf' })).status).toBe(400);
    expect((await send(f, 'PUT', '/books/api/books/9/shelf', t, { shelf: 'read' })).status).toBe(404);
  });
  it('needs the owner token to add a book or run a sync', async () => {
    const f = seed();
    expect((await send(f, 'POST', '/books/api/books', {}, { title: 'X' })).status).toBe(401);
    expect((await send(f, 'POST', '/books/api/sync/hardcover')).status).toBe(401);
    expect((await send(f, 'POST', '/books/api/sync/openlibrary')).status).toBe(401);
  });
  it('the old reader routes are gone', async () => {
    const f = seed();
    const t = bearer(await token(claims()));
    expect((await send(f, 'GET', '/books/api/books/1/file', t)).status).toBe(404);
    expect((await send(f, 'POST', '/books/api/books/1/import', t, { source: 'gutenberg', id: 1 })).status).toBe(404);
    expect((await send(f, 'GET', '/books/api/books/1/progress', t)).status).toBe(404);
    expect((await send(f, 'POST', '/books/api/books/1/progress', t, { percent: 5 })).status).toBe(404);
  });
});

describe('turnstile', () => {
  it('rejects a missing token without calling siteverify', async () => {
    expect(await verifyTurnstile(undefined, PASS_SECRET)).toBe(false);
    expect(await verifyTurnstile('', PASS_SECRET)).toBe(false);
    expect(await verifyTurnstile('x'.repeat(2049), PASS_SECRET)).toBe(false);
    expect(jwksFetch).not.toHaveBeenCalled();
  });
  it('rejects a fake token and accepts the dummy token with the pass secret', async () => {
    expect(await verifyTurnstile('fake-token', PASS_SECRET)).toBe(false);
    expect(await verifyTurnstile(DUMMY_TOKEN, FAIL_SECRET)).toBe(false);
    expect(await verifyTurnstile(DUMMY_TOKEN, PASS_SECRET, { remoteip: '203.0.113.9' })).toBe(true);
    const body = new URLSearchParams(String(jwksFetch.mock.calls.at(-1)?.[1]?.body));
    expect(body.get('remoteip')).toBe('203.0.113.9');
  });
  it('throws when the secret is not set', async () => {
    await expect(verifyTurnstile(DUMMY_TOKEN, '')).rejects.toThrow('TURNSTILE_SECRET');
  });

  const stmt = { bind() { return stmt; }, all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) };
  const env = {
    ASSETS: { fetch: async () => new Response('asset') }, DB: { prepare: () => stmt },
    FIREBASE_PROJECT_ID: PROJECT, OWNER_EMAIL: 'owner@example.com', TURNSTILE_SECRET: PASS_SECRET,
  } as unknown as Env;
  const session = async (body: unknown, bearer?: string) =>
    worker.fetch(new Request('https://books.oriz.in/api/auth/session', {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    }), env);

  it('sign-in check rejects a missing or fake Turnstile token with 403', async () => {
    const t = await token(claims());
    const a = await session({}, t);
    expect(a.status).toBe(403);
    expect(await a.json()).toMatchObject({ error: 'captcha-failed' });
    expect((await session({ turnstileToken: 'fake-token' }, t)).status).toBe(403);
  });
  it('sign-in check needs both a passing Turnstile token and the owner token', async () => {
    expect((await session({ turnstileToken: DUMMY_TOKEN })).status).toBe(401);
    expect((await session({ turnstileToken: DUMMY_TOKEN }, await token(claims({ sub: 'x', email: 'x@example.com' })))).status).toBe(403);
    const ok = await session({ turnstileToken: DUMMY_TOKEN }, await token(claims()));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ owner: true, turnstile: 'verified' });
  });
});
