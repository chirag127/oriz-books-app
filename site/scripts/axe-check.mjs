// axe-core check in Edge via playwright-core, at 390 and 1280 px in light and dark.
// Usage: node scripts/axe-check.mjs http://127.0.0.1:8790/books/ ...  Fails on any serious or critical issue.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const browser = await chromium.launch({ channel: 'msedge' });
let bad = 0;
for (const width of [390, 1280]) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: scheme });
    for (const url of process.argv.slice(2)) {
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      await page.addScriptTag({ content: axe });
      const v = await page.evaluate(async () => (await window.axe.run()).violations.map((x) => ({ impact: x.impact, id: x.id, n: x.nodes.length })));
      const severe = v.filter((x) => x.impact === 'serious' || x.impact === 'critical');
      const list = v.map((x) => `${x.impact} ${x.id} (${x.n})`);
      console.log(`${width} ${scheme} ${url}: ${severe.length} serious/critical, ${v.length} total${list.length ? `\n  ${list.join('\n  ')}` : ''}`);
      bad += severe.length;
      await page.close();
    }
    await ctx.close();
  }
}
await browser.close();
process.exit(bad ? 1 : 0);
