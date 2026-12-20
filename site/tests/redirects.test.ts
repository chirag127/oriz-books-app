import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Workers static assets _redirects: "[source] [destination] [code]", one per line, "*" is a greedy splat.
// https://developers.cloudflare.com/workers/static-assets/redirects/
const file = new URL('../public/_redirects', import.meta.url);
const rules = () =>
  readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [from, to, code] = l.split(/\s+/);
    return { from: from!, to: to!, code: Number(code ?? 302) };
  });
const resolve = (path: string) => {
  for (const r of rules()) {
    const hit = r.from.endsWith('*') ? path.startsWith(r.from.slice(0, -1)) : path === r.from;
    if (hit) return [r.to, r.code];
  }
  return null;
};

describe('old reader redirect', () => {
  it('sends /books/reader/ and everything under it to /books/ with a 301', () => {
    expect(resolve('/books/reader/')).toEqual(['/books/', 301]);
    expect(resolve('/books/reader')).toEqual(['/books/', 301]);
    expect(resolve('/books/reader/index.html')).toEqual(['/books/', 301]);
    expect(resolve('/books/reader/anything/else')).toEqual(['/books/', 301]);
  });
  it('leaves the shelves alone', () => {
    expect(resolve('/books/')).toBeNull();
    expect(resolve('/books/reading/')).toBeNull();
    expect(resolve('/books/read/')).toBeNull();
  });
  it('the build moves _redirects to the assets root', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toContain('scripts/place-redirects.mjs');
    expect(existsSync(new URL('../scripts/place-redirects.mjs', import.meta.url))).toBe(true);
  });
  it('the reader page and its code are gone', () => {
    for (const p of ['../src/pages/reader/index.astro', '../src/lib/reader.ts', '../scripts/vendor-foliate.mjs']) expect(existsSync(new URL(p, import.meta.url))).toBe(false);
    const pkg = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    expect(pkg).not.toMatch(/pdfjs-dist|foliate/);
  });
});
