import { describe, expect, it } from 'vitest';
import { clearJwksCache, verifyAccessJwt } from '../src/lib/access';
import { cleanIsbn, parseCsv, parseGoodreads } from '../src/lib/goodreads';
import { authHeader, mapUserBook } from '../src/lib/hardcover';
import { classifyUrl, isArchivePublicDomain, standardEbooksEpubUrl } from '../src/lib/legal-sources';
import { moveToShelf, shelfForProgress } from '../src/lib/shelves';

describe('shelf logic', () => {
  const now = '2026-12-19T00:00:00Z';
  it('starts reading with a start date', () => {
    expect(moveToShelf(null, 'reading', now)).toEqual({ shelf: 'reading', started_at: now, finished_at: null });
  });
  it('keeps start date when finishing', () => {
    const r = moveToShelf({ shelf: 'reading', started_at: '2026-01-01', finished_at: null }, 'read', now);
    expect(r).toEqual({ shelf: 'read', started_at: '2026-01-01', finished_at: now });
  });
  it('clears dates for want to read', () => {
    expect(moveToShelf({ shelf: 'read', started_at: 'a', finished_at: 'b' }, 'want_to_read', now)).toEqual({ shelf: 'want_to_read', started_at: null, finished_at: null });
  });
  it('rejects unknown shelves', () => {
    expect(() => moveToShelf(null, 'nope' as never, now)).toThrow();
  });
  it('progress moves shelves', () => {
    expect(shelfForProgress('want_to_read', 10)).toBe('reading');
    expect(shelfForProgress('reading', 100)).toBe('read');
    expect(shelfForProgress(null, 0)).toBe('want_to_read');
    expect(() => shelfForProgress('reading', 101)).toThrow();
  });
});

describe('hardcover mapping', () => {
  const ub = {
    id: 1, status_id: 2, rating: 4,
    book: { id: 99, title: ' Dune ', pages: 400, contributions: [{ author: { name: 'Frank Herbert' } }, { contribution: 'Illustrator', author: { name: 'X Y' } }] },
    edition: { isbn_13: '9780441013593', pages: 200 },
    user_book_reads: [{ progress_pages: 50, started_at: '2026-01-01', finished_at: null }],
  };
  it('maps currently reading with percent from edition pages', () => {
    expect(mapUserBook(ub)).toMatchObject({ hardcover_id: 99, title: 'Dune', authors: 'Frank Herbert', shelf: 'reading', percent: 25, isbn13: '9780441013593', finished_at: null });
  });
  it('maps read to 100 percent and skips DNF and ignored', () => {
    expect(mapUserBook({ ...ub, status_id: 3 })?.percent).toBe(100);
    expect(mapUserBook({ ...ub, status_id: 5 })).toBeNull();
    expect(mapUserBook({ ...ub, status_id: 6 })).toBeNull();
    expect(mapUserBook({ ...ub, status_id: 1 })?.shelf).toBe('want_to_read');
  });
  it('builds a bearer header', () => {
    expect(authHeader('abc')).toBe('Bearer abc');
    expect(authHeader('Bearer abc')).toBe('Bearer abc');
    expect(() => authHeader(' ')).toThrow();
  });
});

describe('goodreads csv', () => {
  const csv = 'Book Id,Title,Author,Additional Authors,ISBN13,My Rating,Number of Pages,Date Read,Date Added,Exclusive Shelf\r\n'
    + '1,"Dune, Book 1",Frank Herbert,,"=""9780441013593""",5,412,2024/05/01,2024/01/02,read\r\n'
    + '2,"A ""quoted"" title",Jane Doe,"A B, C D",="",0,,,2025/01/01,to-read\n'
    + '3,Skip me,X,,,0,,,,custom-shelf\n';
  it('parses quotes and CRLF', () => {
    expect(parseCsv('a,"b,""c"""\r\n1,2')).toEqual([['a', 'b,"c"'], ['1', '2']]);
  });
  it('maps rows', () => {
    const b = parseGoodreads(csv);
    expect(b).toHaveLength(2);
    expect(b[0]).toMatchObject({ title: 'Dune, Book 1', isbn13: '9780441013593', shelf: 'read', rating: 5, pages: 412, finished_at: '2024-05-01' });
    expect(b[1]).toMatchObject({ title: 'A "quoted" title', authors: 'Jane Doe, A B, C D', isbn13: null, rating: null, shelf: 'want_to_read' });
  });
  it('rejects non-goodreads files', () => {
    expect(() => parseGoodreads('a,b\n1,2')).toThrow(/missing column/);
  });
  it('cleans isbn', () => {
    expect(cleanIsbn('="0441013597"')).toBe('0441013597');
    expect(cleanIsbn('12')).toBeNull();
  });
});

describe('legal sources', () => {
  it('classifies hosts and rejects http', () => {
    expect(classifyUrl('https://www.gutenberg.org/ebooks/1')).toBe('gutenberg');
    expect(classifyUrl('https://ia800.us.archive.org/x')).toBe('archive');
    expect(classifyUrl('https://example.com/a.epub')).toBe('user');
    expect(() => classifyUrl('http://example.com')).toThrow();
  });
  it('builds standard ebooks url', () => {
    expect(standardEbooksEpubUrl('jane-austen/pride-and-prejudice')).toBe('https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice/downloads/jane-austen_pride-and-prejudice.epub');
    expect(() => standardEbooksEpubUrl('../x')).toThrow();
  });
  it('checks archive license', () => {
    expect(isArchivePublicDomain({ licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' })).toBe(true);
    expect(isArchivePublicDomain({ rights: 'All rights reserved' })).toBe(false);
  });
});

describe('access jwt', () => {
  const team = 'https://team.cloudflareaccess.com';
  const aud = 'aud123';
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  async function setup(claims: Record<string, unknown>, kid = 'k1') {
    const kp = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
    const data = `${enc({ alg: 'RS256', kid })}.${enc(claims)}`;
    const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(data))).toString('base64url');
    const fetcher = (async () => new Response(JSON.stringify({ keys: [jwk] }))) as unknown as typeof fetch;
    clearJwksCache();
    return { token: `${data}.${sig}`, fetcher };
  }
  const good = { aud: [aud], iss: team, exp: 2_000_000_000, email: 'me@example.com' };
  it('accepts a valid token', async () => {
    const { token, fetcher } = await setup(good);
    await expect(verifyAccessJwt(token, { teamDomain: team, aud }, fetcher, 1_900_000_000)).resolves.toMatchObject({ email: 'me@example.com' });
  });
  it('rejects wrong audience, expiry, issuer, tamper, missing', async () => {
    const cfg = { teamDomain: team, aud };
    let s = await setup({ ...good, aud: ['other'] });
    await expect(verifyAccessJwt(s.token, cfg, s.fetcher, 1_900_000_000)).rejects.toThrow('bad audience');
    s = await setup({ ...good, exp: 10 });
    await expect(verifyAccessJwt(s.token, cfg, s.fetcher, 1_900_000_000)).rejects.toThrow('expired');
    s = await setup({ ...good, iss: 'https://evil.example' });
    await expect(verifyAccessJwt(s.token, cfg, s.fetcher, 1_900_000_000)).rejects.toThrow('bad issuer');
    s = await setup(good);
    const [h, , sig] = s.token.split('.');
    await expect(verifyAccessJwt(`${h}.${enc({ ...good, email: 'x' })}.${sig}`, cfg, s.fetcher, 1_900_000_000)).rejects.toThrow('bad signature');
    s = await setup(good, 'k2');
    await expect(verifyAccessJwt(s.token, cfg, s.fetcher, 1_900_000_000)).rejects.toThrow('unknown key');
    await expect(verifyAccessJwt(null, cfg, s.fetcher)).rejects.toThrow('missing token');
  });
});
