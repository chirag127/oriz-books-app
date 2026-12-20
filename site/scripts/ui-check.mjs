// Browser regression check in Edge via playwright-core. Usage: node scripts/ui-check.mjs http://127.0.0.1:8790/
// Fails when: any request answers 4xx/5xx, the first covers load lazily, or the palette input focus ring is clipped.
import { chromium } from 'playwright-core';

const base = process.argv[2] ?? 'http://127.0.0.1:8790/';
const browser = await chromium.launch({ channel: 'msedge' });
const fails = [];
for (const width of [390, 1280]) {
  for (const scheme of ['light', 'dark']) {
    const tag = `${width} ${scheme}`;
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('response', (r) => { if (r.status() >= 400) fails.push(`${tag}: HTTP ${r.status()} ${r.url()}`); });
    await page.goto(base, { waitUntil: 'load' });
    // Browsers request /favicon.ico on their own when the page names no icon; Playwright does not report it.
    const icon = await page.evaluate(() => document.querySelector('link[rel~="icon"]')?.getAttribute('href') ?? null);
    if (!icon) fails.push(`${tag}: no <link rel="icon">, so the browser requests /favicon.ico (404)`);
    else {
      const res = await page.request.get(new URL(icon, page.url()).href);
      if (!res.ok()) fails.push(`${tag}: icon ${icon} answers HTTP ${res.status()}`);
    }
    await page.waitForSelector('.book-grid img, .book-grid .cover-fallback', { timeout: 10_000 });
    const first = await page.evaluate(() => [...document.querySelectorAll('.book-grid img')].slice(0, 4).map((i) => i.loading));
    if (!first.length || first.some((l) => l !== 'eager')) fails.push(`${tag}: first covers load ${JSON.stringify(first)}, want eager`);
    await page.waitForTimeout(1500);
    await page.keyboard.press('Control+k');
    const input = page.locator('[data-slot=command-input]');
    await input.waitFor({ timeout: 5000 });
    // Let the dialog open animation finish before measuring.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
    await input.focus();
    await page.keyboard.type('r');
    const clip = await page.evaluate(() => {
      const i = document.querySelector('[data-slot=command-input]');
      const cs = getComputedStyle(i);
      const reach = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);
      const r = i.getBoundingClientRect();
      // The nearest ancestor that clips its overflow.
      let p = i.parentElement;
      while (p && getComputedStyle(p).overflow === 'visible') p = p.parentElement;
      const c = p.getBoundingClientRect();
      const out = r.top - reach < c.top || r.left - reach < c.left || r.right + reach > c.right || r.bottom + reach > c.bottom;
      return { visible: cs.outlineStyle !== 'none', reach, out };
    });
    if (!clip.visible) fails.push(`${tag}: palette input has no focus outline`);
    if (clip.out) fails.push(`${tag}: palette input focus ring is clipped (reach ${clip.reach}px)`);
    if (width === 390) await page.screenshot({ path: `${process.env.TEMP}/books-ui-${scheme}.png` });
    await ctx.close();
  }
}
await browser.close();
console.log(fails.length ? `ui-check FAIL\n  ${fails.join('\n  ')}` : 'ui-check OK: no 4xx/5xx, eager covers, focus ring inside the dialog (390 and 1280, light and dark)');
process.exit(fails.length ? 1 : 0);
