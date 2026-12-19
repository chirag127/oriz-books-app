import type { Shelf } from './shelves';

export const HARDCOVER_URL = 'https://api.hardcover.app/v1/graphql';

/** Status ids from docs.hardcover.app/api/graphql/schemas/userbooks/. */
export const HC_STATUS: Record<number, Shelf | null> = { 1: 'want_to_read', 2: 'reading', 3: 'read', 4: 'reading', 5: null, 6: null };
export const SHELF_TO_HC: Record<Shelf, number> = { want_to_read: 1, reading: 2, read: 3 };

export const LIBRARY_QUERY = `query OrizLibrary($offset: Int!) {
  me {
    id
    user_books(order_by: {id: asc}, limit: 100, offset: $offset) {
      id
      status_id
      rating
      first_started_reading_date
      last_read_date
      book { id title pages contributions { contribution author { name } } }
      edition { isbn_13 pages }
      user_book_reads(order_by: {id: desc}, limit: 1) { progress_pages started_at finished_at }
    }
  }
}`;

export interface HcUserBook {
  id: number;
  status_id: number;
  rating: number | null;
  first_started_reading_date?: string | null;
  last_read_date?: string | null;
  book: { id: number; title: string; pages: number | null; contributions?: { contribution?: string | null; author: { name: string } | null }[] };
  edition?: { isbn_13: string | null; pages: number | null } | null;
  user_book_reads?: { progress_pages: number | null; started_at: string | null; finished_at: string | null }[];
}

export interface MappedBook {
  hardcover_id: number; title: string; authors: string; isbn13: string | null; pages: number | null;
  shelf: Shelf; rating: number | null; started_at: string | null; finished_at: string | null; percent: number | null;
}

export function mapUserBook(ub: HcUserBook): MappedBook | null {
  const shelf = HC_STATUS[ub.status_id];
  if (!shelf || !ub.book?.title) return null;
  const authors = (ub.book.contributions ?? []).filter((c) => !c.contribution || c.contribution === 'Author').map((c) => c.author?.name).filter(Boolean).join(', ');
  const pages = ub.edition?.pages ?? ub.book.pages ?? null;
  const read = ub.user_book_reads?.[0];
  let percent: number | null = null;
  if (read?.progress_pages != null && pages) percent = Math.min(100, Math.round((read.progress_pages / pages) * 1000) / 10);
  if (shelf === 'read') percent = 100;
  return {
    hardcover_id: ub.book.id,
    title: ub.book.title.trim(),
    authors,
    isbn13: ub.edition?.isbn_13 ?? null,
    pages,
    shelf,
    rating: ub.rating ?? null,
    started_at: read?.started_at ?? ub.first_started_reading_date ?? null,
    finished_at: shelf === 'read' ? (read?.finished_at ?? ub.last_read_date ?? null) : null,
    percent,
  };
}

/** Hardcover expects the header `authorization: Bearer <token>`. Accept a token pasted with or without the prefix. */
export function authHeader(token: string): string {
  const t = token.trim();
  if (!t) throw new Error('HARDCOVER_TOKEN is empty');
  return /^bearer\s/i.test(t) ? t : `Bearer ${t}`;
}

export async function fetchLibrary(token: string, fetcher: typeof fetch = fetch): Promise<MappedBook[]> {
  const out: MappedBook[] = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const res = await fetcher(HARDCOVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader(token), 'user-agent': 'oriz-books' },
      body: JSON.stringify({ query: LIBRARY_QUERY, variables: { offset } }),
    });
    if (!res.ok) throw new Error(`Hardcover HTTP ${res.status}`);
    const json = (await res.json()) as { data?: { me: { user_books: HcUserBook[] }[] | { user_books: HcUserBook[] } }; errors?: { message: string }[] };
    if (json.errors?.length) throw new Error(`Hardcover: ${json.errors[0]!.message}`);
    const me = Array.isArray(json.data?.me) ? json.data?.me[0] : json.data?.me;
    const page = me?.user_books ?? [];
    for (const ub of page) { const m = mapUserBook(ub); if (m) out.push(m); }
    if (page.length < 100) break;
  }
  return out;
}
