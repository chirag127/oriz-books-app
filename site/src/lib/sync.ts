// Pure sync rules. The site is the source of truth; for a book on both sides, the newer write wins and the site wins a tie.
import type { MappedBook } from './hardcover';
import type { Shelf } from './shelves';

/** Milliseconds for SQLite ("2026-12-20 12:00:00", UTC), ISO and Hardcover timestamptz values. 0 when unknown. */
export function toMillis(v: string | null | undefined): number {
  if (!v) return 0;
  let s = v.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  s = s.replace(/(\.\d{3})\d+/, '$1');
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

/** ISO form of a timestamp, or `fallback` when it cannot be read. */
export function toIso(v: string | null | undefined, fallback: string): string {
  const t = toMillis(v);
  return t ? new Date(t).toISOString() : fallback;
}

/** Last write wins; the site wins a tie or when the other side has no time. */
export function winner(siteAt: string | null | undefined, sourceAt: string | null | undefined): 'site' | 'source' {
  return toMillis(sourceAt) > toMillis(siteAt) ? 'source' : 'site';
}

const norm = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Loose match key: main title (before ":" or "(") plus the first author, letters and digits only. */
export function matchKey(title: string, authors: string): string {
  const main = title.split(/[:(]/)[0] ?? title;
  const first = authors.split(',')[0] ?? '';
  return `${norm(main)}|${norm(first)}`;
}

export interface SiteBook {
  id: number; title: string; authors: string; isbn13: string | null; ol_key: string | null; cover_id: number | null;
  hardcover_id: number | null; hc_user_book_id: number | null;
  shelf: Shelf; started_at: string | null; finished_at: string | null; rating: number | null; updated_at: string;
}

export interface HardcoverPlan {
  /** On Hardcover only: add to the site. */
  inserts: MappedBook[];
  /** Hardcover is newer: take its shelf. */
  pulls: { id: number; old: Shelf; book: MappedBook; prev: SiteBook }[];
  /** The site is newer or tied: write the site shelf to Hardcover. */
  pushes: { id: number; userBookId: number; bookId: number; from: Shelf; to: Shelf }[];
  /** Site book matched by ISBN or title: store its Hardcover ids. */
  links: { id: number; book: MappedBook }[];
}

export function planHardcover(site: SiteBook[], hc: MappedBook[]): HardcoverPlan {
  const plan: HardcoverPlan = { inserts: [], pulls: [], pushes: [], links: [] };
  const byHc = new Map<number, SiteBook>();
  const byIsbn = new Map<string, SiteBook>();
  const byKey = new Map<string, SiteBook>();
  for (const s of site) {
    if (s.hardcover_id != null) { byHc.set(s.hardcover_id, s); continue; }
    if (s.isbn13 && !byIsbn.has(s.isbn13)) byIsbn.set(s.isbn13, s);
    const k = matchKey(s.title, s.authors);
    if (!byKey.has(k)) byKey.set(k, s);
  }
  const used = new Set<number>();
  for (const b of hc) {
    let s = byHc.get(b.hardcover_id);
    if (!s) {
      const c = (b.isbn13 ? byIsbn.get(b.isbn13) : undefined) ?? byKey.get(matchKey(b.title, b.authors));
      if (c && !used.has(c.id)) s = c;
    }
    if (!s) { plan.inserts.push(b); continue; }
    if (used.has(s.id)) continue;
    used.add(s.id);
    if (s.hardcover_id !== b.hardcover_id || s.hc_user_book_id !== b.user_book_id) plan.links.push({ id: s.id, book: b });
    if (s.shelf === b.shelf) continue;
    if (winner(s.updated_at, b.updated_at) === 'source') plan.pulls.push({ id: s.id, old: s.shelf, book: b, prev: s });
    else plan.pushes.push({ id: s.id, userBookId: b.user_book_id, bookId: b.hardcover_id, from: b.shelf, to: s.shelf });
  }
  return plan;
}
