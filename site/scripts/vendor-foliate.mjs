// Copies foliate-js (MIT) into public/vendor at a pinned commit. Run after install: node scripts/vendor-foliate.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const COMMIT = '78914aef4466eb960965702401634c2cb348e9b1';
const dest = 'public/vendor/foliate-js';
if (existsSync(`${dest}/view.js`)) {
  console.log('foliate-js present');
  process.exit(0);
}
execFileSync('git', ['clone', '--filter=blob:none', 'https://github.com/johnfactotum/foliate-js.git', dest], { stdio: 'inherit' });
execFileSync('git', ['-C', dest, 'checkout', COMMIT], { stdio: 'inherit' });
rmSync(`${dest}/.git`, { recursive: true, force: true });
console.log(`foliate-js ${COMMIT} in ${dest}`);
