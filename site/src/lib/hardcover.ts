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
      updated_at
      first_started_reading_date
      last_read_date
      book { id title pages contributions { contribution author { name } } }
      edition { isbn_13 pages }
      user_book_reads(order_by: {id: desc}, limit: 1) { progress_pages started_at finished_at }
    }
  }
}`;

// Mutations and input types from the Hardcover SDK schema snapshot (hardcoverapp/hardcover-sdk,
// api-snapshot/schema.graphql and spec/01-api-surface.md): insert_user_book(object: UserBookCreateInput!)
// and update_user_book(id: Int!, object: UserBookUpdateInput!) both return UserBookIdType { id error user_book }.
/** The owner's library entry for one book, so a push never adds a second entry. */
export const FIND_USER_BOOK = `query OrizFindUserBook($bookId: Int!) {
  me {
    user_books(where: {book_id: {_eq: $bookId}}, limit: 1) { id }
  }
}`;
export const INSERT_USER_BOOK = `mutation OrizInsertUserBook($object: UserBookCreateInput!) {
  insert_user_book(object: $object) { id error }
}`;
export const UPDATE_USER_BOOK = `mutation OrizUpdateUserBook($id: Int!, $object: UserBookUpdateInput!) {
  update_user_book(id: $id, object: $object) { id error }
}`;

export interface HcUserBook {
  id: number;
  status_id: number;
  rating: number | null;
  updated_at?: string | null;
  first_started_reading_date?: string | null;
  last_read_date?: string | null;
  book: { id: number; title: string; pages: number | null; contributions?: { contribution?: string | null; author: { name: string } | null }[] };
  edition?: { isbn_13: string | null; pages: number | null } | null;
  user_book_reads?: { progress_pages: number | null; started_at: string | null; finished_at: string | null }[];
}

export interface MappedBook {
  hardcover_id: number; user_book_id: number; title: string; authors: string; isbn13: string | null; pages: number | null;
  shelf: Shelf; rating: number | null; started_at: string | null; finished_at: string | null; percent: number | null;
  /** When Hardcover last changed the library entry. */
  updated_at: string | null;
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
    user_book_id: ub.id,
    title: ub.book.title.trim(),
    authors,
    isbn13: ub.edition?.isbn_13 ?? null,
    pages,
    shelf,
    rating: ub.rating ?? null,
    started_at: read?.started_at ?? ub.first_started_reading_date ?? null,
    finished_at: shelf === 'read' ? (read?.finished_at ?? ub.last_read_date ?? null) : null,
    percent,
    updated_at: ub.updated_at ?? null,
  };
}

/** Hardcover expects the header `authorization: Bearer <token>`. Accept a token pasted with or without the prefix. */
export function authHeader(token: string): string {
  const t = token.trim();
  if (!t) throw new Error('HARDCOVER_TOKEN is empty');
  return /^bearer\s/i.test(t) ? t : `Bearer ${t}`;
}

async function hcRequest<T>(token: string, query: string, variables: Record<string, unknown>, fetcher: typeof fetch): Promise<T> {
  const res = await fetcher(HARDCOVER_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: authHeader(token), 'user-agent': 'oriz-books' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Hardcover HTTP ${res.status}`);
  const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length) throw new Error(`Hardcover: ${json.errors[0]!.message}`);
  if (!json.data) throw new Error('Hardcover: empty response');
  return json.data;
}

/** `me` is a list in the Hardcover schema; accept a single object too. */
const firstMe = <T>(me: T[] | T | undefined): T | undefined => (Array.isArray(me) ? me[0] : me);

export async function fetchLibrary(token: string, fetcher: typeof fetch = fetch): Promise<MappedBook[]> {
  const out: MappedBook[] = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const data = await hcRequest<{ me: { user_books: HcUserBook[] }[] | { user_books: HcUserBook[] } }>(token, LIBRARY_QUERY, { offset }, fetcher);
    const page = firstMe(data.me)?.user_books ?? [];
    for (const ub of page) { const m = mapUserBook(ub); if (m) out.push(m); }
    if (page.length < 100) break;
  }
  return out;
}

export interface PushTarget { userBookId: number | null; bookId: number; shelf: Shelf }
type IdEnvelope = { id: number | null; error: string | null } | null;

/** Write one shelf to Hardcover: update the library entry, or add the book when it has none. Throws on any error. */
export async function pushShelf(token: string, t: PushTarget, fetcher: typeof fetch = fetch): Promise<{ userBookId: number }> {
  const status_id = SHELF_TO_HC[t.shelf];
  let id = t.userBookId;
  if (id == null) {
    const found = await hcRequest<{ me: { user_books: { id: number }[] }[] | { user_books: { id: number }[] } }>(token, FIND_USER_BOOK, { bookId: t.bookId }, fetcher);
    id = firstMe(found.me)?.user_books?.[0]?.id ?? null;
  }
  if (id != null) {
    const r = (await hcRequest<{ update_user_book: IdEnvelope }>(token, UPDATE_USER_BOOK, { id, object: { status_id } }, fetcher)).update_user_book;
    if (!r || r.error) throw new Error(`Hardcover: ${r?.error ?? 'no result from update_user_book'}`);
    return { userBookId: r.id ?? id };
  }
  const r = (await hcRequest<{ insert_user_book: IdEnvelope }>(token, INSERT_USER_BOOK, { object: { book_id: t.bookId, status_id } }, fetcher)).insert_user_book;
  if (!r || r.error || r.id == null) throw new Error(`Hardcover: ${r?.error ?? 'no id from insert_user_book'}`);
  return { userBookId: r.id };
}
