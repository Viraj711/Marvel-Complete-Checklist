#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   verify-data.mjs — proves the checklist data is unchanged.

   Compares index.html with the original (default: `main` in git):
     1. the raw text of the `phases` array is identical (line endings aside: original CRLF, new LF)
     2. every phase (id, label, accent, era…) and every item
        (id, type, title, year, note, stream) is deep-equal,
        in the same order
     3. every line of titles-before.txt is present, in order
     4. no duplicate item ids; STORAGE_KEY is unchanged

   Usage:  node tools/verify-data.mjs [--base main] [--file index.html]
════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const base = arg('--base', 'main');
const file = path.resolve(ROOT, arg('--file', 'index.html'));

const newHtml = fs.readFileSync(file, 'utf8');
const oldHtml = execFileSync('git', ['show', `${base}:index.html`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });

const rawBlock = h => {
  const a = h.indexOf('const phases = [');
  const end = ']; // end phases';
  const b = h.indexOf(end);
  assert.ok(a > -1 && b > a, 'phases array not found');
  return h.slice(a, b + end.length).replace(/\r\n/g, '\n');   // the original file used CRLF; the new one uses LF
};
const parse = block => JSON.parse(vm.runInNewContext('JSON.stringify' + '(' + '(function(){' + block + '\n; return phases; })())', Object.create(null), { timeout: 2000 }));

let failed = 0;
const check = (name, fn) => { try { fn(); console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 4).join('\n       ')); } };

const oldBlock = rawBlock(oldHtml), newBlock = rawBlock(newHtml);
const oldPhases = parse(oldBlock), newPhases = parse(newBlock);
const flat = ph => ph.flatMap(p => p.items.map(i => ({ ...i, phase: p.id })));
const oldItems = flat(oldPhases), newItems = flat(newPhases);

console.log(`Comparing ${path.relative(ROOT, file)} with ${base}:index.html\n`);
console.log(`  items:  ${oldItems.length} before → ${newItems.length} now`);
console.log(`  phases: ${oldPhases.length} before → ${newPhases.length} now\n`);

check('phases array text is identical (ignoring CRLF/LF line endings)', () => assert.equal(newBlock, oldBlock));
check('same number of phases and items', () => { assert.equal(newPhases.length, oldPhases.length); assert.equal(newItems.length, oldItems.length); });
check('phases deep-equal (id, label, fullLabel, accent, era, order)', () =>
  assert.deepEqual(newPhases.map(({ items, ...rest }) => rest), oldPhases.map(({ items, ...rest }) => rest)));
check('every item deep-equal, same order (id, type, title, year, note, stream)', () => assert.deepEqual(newItems, oldItems));
check('no item moved to another phase', () => {
  const where = new Map(oldItems.map(i => [i.id, i.phase]));
  newItems.forEach(i => assert.equal(i.phase, where.get(i.id), `${i.id} moved`));
});
check('no duplicate ids', () => assert.equal(new Set(newItems.map(i => i.id)).size, newItems.length));

const titlesFile = path.join(ROOT, 'titles-before.txt');
if (fs.existsSync(titlesFile)) {
  const before = fs.readFileSync(titlesFile, 'utf8').split('\n').filter(Boolean);
  check(`titles-before.txt: all ${before.length} titles present, unchanged, same order`, () => assert.deepEqual(newItems.map(i => i.title), before));
  check('titles-before.txt matches the original on main too', () => assert.deepEqual(oldItems.map(i => i.title), before));
}

check('localStorage progress key unchanged', () => {
  const key = h => (h.match(/const STORAGE_KEY = '([^']+)'/) || [])[1];
  assert.equal(key(newHtml), 'marvel-watchlist-v3');
  assert.equal(key(newHtml), key(oldHtml));
});

console.log(failed ? `\n${failed} CHECK(S) FAILED` : '\nAll checks passed: no title or item was removed, renamed, changed or reordered.');
process.exit(failed ? 1 : 0);
