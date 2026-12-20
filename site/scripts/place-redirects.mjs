// Astro copies public/ into out/books/ (base /books). Workers static assets read _redirects from the
// root of the assets directory (out/), so move it there after the build.
import { existsSync, renameSync } from 'node:fs';

const from = 'out/books/_redirects';
const to = 'out/_redirects';
if (!existsSync(from)) {
  console.error(`place-redirects: ${from} is missing`);
  process.exit(1);
}
renameSync(from, to);
console.log(`place-redirects: ${to}`);
