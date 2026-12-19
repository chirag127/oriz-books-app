// axe-core check in Edge via playwright-core. Usage: node scripts/axe-check.mjs http://localhost:8790/ ...
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const browser = await chromium.launch({ channel: 'msedge' });
let bad = 0;
for (const url of process.argv.slice(2)) {
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.addScriptTag({ content: axe });
  const r = await page.evaluate(async () => (await window.axe.run()).violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length})`));
  console.log(`${url}: ${r.length} violations${r.length ? `\n  ${r.join('\n  ')}` : ''}`);
  bad += r.length;
  await page.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
