import type { Shelf } from './shelves';

const UA = 'oriz-books (oriz.in/books)';

/** `default=false` makes Open Library answer 404 instead of a blank 1x1 image when it has no cover (openlibrary.org/dev/docs/api/covers). */
export function coverUrl(b: { cover_id?: number | null; isbn13?: string | null }, size: 'S' | 'M' | 'L' = 'M'): string | null {
  if (b.cover_id) return `https://covers.openlibrary.org/b/id/${b.cover_id}-${size}.jpg?default=false`;
  if (b.isbn13) return `https://covers.openlibrary.org/b/isbn/${b.isbn13}-${size}.jpg?default=false`;
  return null;
}

export interface OlMatch { ol_key: string; title: string; authors: string; cover_id: number | null; isbn13: string | null; pages: number | null }

export async function searchOpenLibrary(q: string, fetcher: typeof fetch = fetch): Promise<OlMatch[]> {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,cover_i,isbn,number_of_pages_median`;
  const res = await fetcher(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`Open Library HTTP ${res.status}`);
  const j = (await res.json()) as { docs: { key: string; title: string; author_name?: string[]; cover_i?: number; isbn?: string[]; number_of_pages_median?: number }[] };
  return j.docs.map((d) => ({
    ol_key: d.key, title: d.title, authors: (d.author_name ?? []).join(', '), cover_id: d.cover_i ?? null,
    isbn13: d.isbn?.find((i) => i.length === 13) ?? null, pages: d.number_of_pages_median ?? null,
  }));
}

// Public reading log, read only (openlibrary.org/dev/docs/api/mybooks):
// https://openlibrary.org/people/<user>/books/{want-to-read,currently-reading,already-read}.json
export const OL_LISTS: readonly (readonly [string, Shelf])[] = [['want-to-read', 'want_to_read'], ['currently-reading', 'reading'], ['already-read', 'read']];

export interface OlLogEntry { ol_key: string; title: string; authors: string; cover_id: number | null; shelf: Shelf; logged_at: string | null }

/** "2026/12/20, 03:04:19" to ISO. The API gives no zone; it is read as UTC. */
export function olLoggedAt(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{4})\/(\d{2})\/(\d{2}),?\s+(\d{2}):(\d{2}):(\d{2})$/.exec(v.trim()) : null;
  if (!m) return null;
  const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

type RawEntry = { work?: { key?: string; title?: string; author_names?: string[]; cover_id?: number | null } | null; logged_date?: string };

export function parseReadingLog(j: unknown, shelf: Shelf): { numFound: number; entries: OlLogEntry[] } {
  const o = j as { numFound?: number; reading_log_entries?: RawEntry[] } | null;
  if (!o || !Array.isArray(o.reading_log_entries)) throw new Error('Open Library: unexpected reading log shape');
  const entries: OlLogEntry[] = [];
  for (const e of o.reading_log_entries) {
    const w = e?.work;
    const title = w?.title?.trim();
    if (!w?.key || !title) continue;
    entries.push({ ol_key: w.key, title, authors: (w.author_names ?? []).join(', '), cover_id: w.cover_id ?? null, shelf, logged_at: olLoggedAt(e.logged_date) });
  }
  return { numFound: Number(o.numFound ?? entries.length), entries };
}

/** Plain GETs of the three public lists. No login, no cookie, no writes. */
export async function fetchReadingLogs(user: string, fetcher: typeof fetch = fetch, maxPages = 4): Promise<OlLogEntry[]> {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(user) || user.includes('..')) throw new Error('bad OPENLIBRARY_USER');
  const out: OlLogEntry[] = [];
  for (const [slug, shelf] of OL_LISTS) {
    let got = 0;
    for (let page = 1; page <= maxPages; page++) {
      const res = await fetcher(`https://openlibrary.org/people/${encodeURIComponent(user)}/books/${slug}.json?page=${page}`, {
        method: 'GET', headers: { 'user-agent': UA, accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`Open Library HTTP ${res.status}`);
      const raw = (await res.json()) as { reading_log_entries?: unknown[] };
      const p = parseReadingLog(raw, shelf);
      out.push(...p.entries);
      got += raw.reading_log_entries?.length ?? 0;
      if (!raw.reading_log_entries?.length || got >= p.numFound) break;
    }
  }
  return out;
}
