import { coverUrl } from './openlibrary';

/** Covers that can be on screen at first paint (two rows on a wide screen) load at once; the rest wait until scrolled to. */
export const EAGER_COVERS = 8;

export function coverLoading(index: number): { loading: 'eager' | 'lazy'; fetchPriority: 'high' | 'auto' } {
  if (index < EAGER_COVERS) return { loading: 'eager', fetchPriority: index < 4 ? 'high' : 'auto' };
  return { loading: 'lazy', fetchPriority: 'auto' };
}

export interface CoverBook { title: string; authors: string; cover_id?: number | null; isbn13?: string | null }

/**
 * One cover box: a title card underneath and the Open Library image on top of it.
 * Open Library sends most covers through two redirects to archive.org (2 to 3 s on a cold load), so the title card
 * shows at once and the image covers it when it arrives. A failed or 1x1 image is removed and the title card stays.
 */
export function buildCover(doc: Pick<Document, 'createElement'>, b: CoverBook, index: number): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'cover';
  const card = doc.createElement('div');
  card.className = 'cover-fallback';
  card.setAttribute('aria-hidden', 'true');
  const t = doc.createElement('span');
  t.className = 'cf-title';
  t.textContent = b.title;
  const a = doc.createElement('span');
  a.className = 'cf-author';
  a.textContent = b.authors;
  card.appendChild(t);
  card.appendChild(a);
  box.appendChild(card);
  const src = coverUrl(b);
  if (!src) return box;
  const img = doc.createElement('img');
  const ld = coverLoading(index);
  img.alt = `Cover of ${b.title}`;
  img.loading = ld.loading;
  img.fetchPriority = ld.fetchPriority;
  img.decoding = 'async';
  img.width = 180;
  img.height = 270;
  img.onload = () => {
    if (img.naturalWidth < 2) img.remove();
    else box.dataset.loaded = '1';
  };
  img.onerror = () => img.remove();
  img.src = src;
  box.appendChild(img);
  return box;
}
