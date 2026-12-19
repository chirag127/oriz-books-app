import type { Shelf } from './shelves';

/** RFC 4180 CSV parser (quotes, doubled quotes, CRLF, newlines in fields). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let field = ''; let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Goodreads wraps ISBNs as ="9780...". */
export function cleanIsbn(v: string | undefined): string | null {
  const d = (v ?? '').replace(/[^0-9Xx]/g, '');
  return d.length === 13 || d.length === 10 ? d.toUpperCase() : null;
}

function gDate(v: string | undefined): string | null {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec((v ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export interface GoodreadsBook {
  goodreads_id: string; title: string; authors: string; isbn13: string | null; pages: number | null;
  shelf: Shelf; rating: number | null; finished_at: string | null; added_at: string | null;
}

const SHELF_MAP: Record<string, Shelf> = { 'to-read': 'want_to_read', 'currently-reading': 'reading', read: 'read' };

export function parseGoodreads(text: string): GoodreadsBook[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const col = (name: string) => head.indexOf(name);
  const need = ['Book Id', 'Title', 'Author', 'Exclusive Shelf'];
  for (const n of need) if (col(n) < 0) throw new Error(`Not a Goodreads export: missing column "${n}"`);
  const get = (r: string[], n: string) => (col(n) >= 0 ? r[col(n)] : undefined);
  const out: GoodreadsBook[] = [];
  for (const r of rows) {
    const shelf = SHELF_MAP[(get(r, 'Exclusive Shelf') ?? '').trim()];
    const title = (get(r, 'Title') ?? '').trim();
    if (!shelf || !title) continue;
    const extra = (get(r, 'Additional Authors') ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    const rating = Number(get(r, 'My Rating'));
    const pages = Number(get(r, 'Number of Pages'));
    out.push({
      goodreads_id: (get(r, 'Book Id') ?? '').trim(),
      title,
      authors: [(get(r, 'Author') ?? '').trim(), ...extra].filter(Boolean).join(', '),
      isbn13: cleanIsbn(get(r, 'ISBN13')),
      pages: Number.isFinite(pages) && pages > 0 ? pages : null,
      shelf,
      rating: rating > 0 ? rating : null,
      finished_at: shelf === 'read' ? gDate(get(r, 'Date Read')) : null,
      added_at: gDate(get(r, 'Date Added')),
    });
  }
  return out;
}
