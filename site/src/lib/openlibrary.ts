export function coverUrl(b: { cover_id?: number | null; isbn13?: string | null }, size: 'S' | 'M' | 'L' = 'M'): string | null {
  if (b.cover_id) return `https://covers.openlibrary.org/b/id/${b.cover_id}-${size}.jpg`;
  if (b.isbn13) return `https://covers.openlibrary.org/b/isbn/${b.isbn13}-${size}.jpg?default=false`;
  return null;
}

export interface OlMatch { ol_key: string; title: string; authors: string; cover_id: number | null; isbn13: string | null; pages: number | null }

export async function searchOpenLibrary(q: string, fetcher: typeof fetch = fetch): Promise<OlMatch[]> {
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,cover_i,isbn,number_of_pages_median`;
  const res = await fetcher(url, { headers: { 'user-agent': 'oriz-books (books.oriz.in)' } });
  if (!res.ok) throw new Error(`Open Library HTTP ${res.status}`);
  const j = (await res.json()) as { docs: { key: string; title: string; author_name?: string[]; cover_i?: number; isbn?: string[]; number_of_pages_median?: number }[] };
  return j.docs.map((d) => ({
    ol_key: d.key, title: d.title, authors: (d.author_name ?? []).join(', '), cover_id: d.cover_i ?? null,
    isbn13: d.isbn?.find((i) => i.length === 13) ?? null, pages: d.number_of_pages_median ?? null,
  }));
}
