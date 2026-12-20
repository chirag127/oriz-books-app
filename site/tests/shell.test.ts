import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Checks the built pages (pnpm build). CI runs only vitest with no build, so this suite runs where out/ exists.
const OUT = join(import.meta.dirname, '..', 'out', 'books');
const built = existsSync(join(OUT, 'index.html'));
const page = (p: string) => readFileSync(join(OUT, p, 'index.html'), 'utf8');
const css = () => {
  const dir = join(OUT, '_astro');
  return readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
};
const navLinks = (html: string, label: string) => {
  const nav = new RegExp(`<nav[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</nav>`).exec(html)?.[1] ?? '';
  return [...nav.matchAll(/<a\s[^>]*>/g)].map((m) => m[0]);
};

describe.skipIf(!built)('kit shell in the built pages', () => {
  it('header nav: plain kit buttons, current page bg-muted, no pills, no underline', () => {
    const links = navLinks(page('reading'), 'Sections');
    expect(links.length).toBe(4);
    for (const a of links) expect(a).not.toMatch(/rounded-full/);
    const cur = links.filter((a) => a.includes('aria-current="page"'));
    expect(cur).toHaveLength(1);
    expect(cur[0]).toMatch(/href="\/books\/reading\/"/);
    expect(cur[0]).toMatch(/\bbg-muted\b/);
    const styles = css();
    expect(styles).not.toMatch(/inset 0 -2px 0/);
    expect(styles).not.toMatch(/data-oriz-header/);
  });
  it('sidebar is the kit Sidebar with the groups Shelves and Tools', () => {
    const html = page('want-to-read');
    expect(html).not.toMatch(/books-sidebar|sb-group|sb-page/);
    const side = /<nav[^>]*aria-label="Books"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
    expect([...side.matchAll(/data-oriz-sidebar-heading[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Shelves', 'Tools']);
    const cur = navLinks(html, 'Books').filter((a) => a.includes('aria-current="page"'));
    expect(cur).toHaveLength(1);
    expect(cur[0]).toMatch(/href="\/books\/want-to-read\/"/);
    expect(cur[0]).toMatch(/\bbg-muted\b/);
    // No site CSS restyles the sidebar (the old one had uppercase headings and a coloured left edge).
    expect(css()).not.toMatch(/\.books-sidebar|\.sb-group|\.sb-page/);
  });
  it('kit footer says AGPL-3.0-or-later, links Cookies, and has no MIT wording', () => {
    for (const p of ['', 'read', 'sign-in']) {
      const html = page(p);
      const footer = /<footer[\s\S]*<\/footer>/.exec(html)?.[0] ?? '';
      expect(footer).toContain('AGPL-3.0-or-later');
      expect(footer).toMatch(/href="\/legal\/cookies\/"[^>]*>Cookies</);
      expect(html).not.toMatch(/\bMIT\b|Cookie policy/);
    }
  });
  it('covers sit on a title card, so a slow cover is never an empty box', () => {
    const styles = css();
    expect(styles).toMatch(/\.book-grid \.cover\{[^}]*position:relative/);
    expect(styles).toMatch(/\.book-grid \.cover>img\{[^}]*position:absolute/);
  });
});
