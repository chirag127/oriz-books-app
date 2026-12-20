import { describe, expect, it } from 'vitest';
import { buildCover } from '../src/lib/covers';
import { coverUrl } from '../src/lib/openlibrary';

// Minimal stand-in for the few DOM calls buildCover makes (the tests run in node, with no DOM library).
class El {
  className = '';
  textContent = '';
  alt = '';
  src = '';
  loading = '';
  fetchPriority = '';
  decoding = '';
  width = 0;
  height = 0;
  naturalWidth = 0;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: El[] = [];
  parent: El | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  appendChild(c: El) { this.append(c); return c; }
  append(...c: El[]) { for (const x of c) { x.parent = this; this.children.push(x); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  find(cls: string): El | undefined { for (const c of this.children) { if (c.className === cls) return c; const d = c.find(cls); if (d) return d; } return undefined; }
}
const doc = { createElement: (t: string) => new El(t) } as unknown as Pick<Document, 'createElement'>;
const book = { title: 'Project Hail Mary', authors: 'Andy Weir', cover_id: 11200092, isbn13: '9780593135204' };
const build = (b: Parameters<typeof buildCover>[1], i = 0) => buildCover(doc, b, i) as unknown as El;
const img = (box: El) => box.children.find((c) => c.tag === 'img');

describe('cover markup', () => {
  it('shows the title and author at once, under the image, so a slow cover is never an empty grey box', () => {
    const box = build(book);
    expect(box.className).toBe('cover');
    expect(box.children.map((c) => c.tag)).toEqual(['div', 'img']);
    const fb = box.find('cover-fallback')!;
    expect(fb.attrs['aria-hidden']).toBe('true');
    expect(box.find('cf-title')!.textContent).toBe('Project Hail Mary');
    expect(box.find('cf-author')!.textContent).toBe('Andy Weir');
    const i = img(box)!;
    expect(i.alt).toBe('Cover of Project Hail Mary');
    expect(i.src).toBe('https://covers.openlibrary.org/b/id/11200092-M.jpg?default=false');
    expect([i.width, i.height, i.loading, i.fetchPriority]).toEqual([180, 270, 'eager', 'high']);
  });
  it('drops the image and keeps the title when the cover fails or is a 1x1 placeholder', () => {
    const failed = build(book);
    img(failed)!.onerror!();
    expect(img(failed)).toBeUndefined();
    expect(failed.find('cf-title')!.textContent).toBe('Project Hail Mary');
    const blank = build(book);
    const b = img(blank)!;
    b.naturalWidth = 1;
    b.onload!();
    expect(img(blank)).toBeUndefined();
  });
  it('marks a real cover as loaded and keeps it', () => {
    const box = build(book, 9);
    const i = img(box)!;
    expect(i.loading).toBe('lazy');
    i.naturalWidth = 180;
    i.onload!();
    expect(img(box)).toBe(i);
    expect(box.dataset.loaded).toBe('1');
  });
  it('shows only the title card when there is no cover id or ISBN', () => {
    const box = build({ title: 'Untitled', authors: '' });
    expect(box.children.map((c) => c.className)).toEqual(['cover-fallback']);
  });
  it('asks Open Library for a 404 instead of a blank 1x1 image when it has no cover', () => {
    expect(coverUrl({ isbn13: '9781441711410' })).toBe('https://covers.openlibrary.org/b/isbn/9781441711410-M.jpg?default=false');
    expect(coverUrl({})).toBeNull();
  });
});
