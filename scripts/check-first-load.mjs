/**
 * Fails when the JavaScript every page downloads before drawing grows past the
 * budget. It is easy to undo code splitting by accident: one static import from
 * the shell into a page pulls that page and its libraries into the first load.
 *
 * Run after `pnpm build`.
 */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = 400;

const html = readFileSync('dist/index.html', 'utf8');
const scripts = [...html.matchAll(/<script[^>]+src="\/([^"]+\.js)"/g)].map((m) => m[1]).filter((f) => f !== 'config.js');
if (scripts.length === 0) throw new Error('No scripts found in dist/index.html');

let total = 0;
for (const file of scripts) {
  const kb = gzipSync(readFileSync(`dist/${file}`)).length / 1024;
  total += kb;
  console.log(`${kb.toFixed(0).padStart(5)} KB  ${file}`);
}
console.log(`${total.toFixed(0).padStart(5)} KB  first load, gzipped (budget ${BUDGET_KB} KB)`);
if (total > BUDGET_KB) {
  console.error('First load is over budget. Load the new code from the page that needs it (React.lazy), or raise BUDGET_KB with a reason.');
  process.exit(1);
}
