#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   verify-data.mjs — proves the checklist data is unchanged.

   Compares index.html with the original (default: the original commit 6ab7301):
     1. the raw text of the `phases` array is identical once the deliberate
        ADDED / CHANGED lists below are undone (line endings aside: original CRLF, new LF)
     2. every phase and every ORIGINAL item (id, type, title, year, note, stream)
        is deep-equal, in the same relative order; only ADDED items are new
     3. every line of titles-before.txt is present, in order
     4. no duplicate item ids; STORAGE_KEY is unchanged

   Usage:  node tools/verify-data.mjs [--base <git ref>] [--file index.html]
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
// the original, pre-redesign list (6ab7301 on main before the UI upgrade); override with --base
const base = arg('--base', '6ab7301');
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

/* ── The ONLY deliberate differences from the original list ─────────────
   ADDED   new items (appended where they belong chronologically; existing items keep their relative order)
   CHANGED in-place corrections: { id: { field: [oldValue, newValue] } }
   Anything else that differs from the original makes this script fail. */
const ADDED = ['p6-8', 'p6-9', 'p6-10'];            // VisionQuest, Marvel Zombies, Your Friendly Neighborhood Spider-Man — Season 2
const CHANGED = {
  'p6-6':  { year: ['2027', '2026'] },              // Wonder Man aired Jan 2026
  'p5-11': { year: ['2024', '2025'] },              // Eyes of Wakanda first aired Aug 2025
  'sv9':   { year: ['TBA', '2027'] },               // Beyond the Spider-Verse now dated 2027
};

// Rewind the new data to "what it would have been" by dropping the additions and undoing the corrections…
const rewound = newItems.filter(i => !ADDED.includes(i.id)).map(i => {
  const c = CHANGED[i.id];
  return c ? { ...i, ...Object.fromEntries(Object.entries(c).map(([f, [oldV]]) => [f, oldV])) } : i;
});
// …and the same for the raw text, line by line.
const rewoundText = newBlock.split('\n')
  .filter(l => !ADDED.some(id => l.includes(`id:'${id}'`)))
  .map(l => { for (const [id, c] of Object.entries(CHANGED)) if (l.includes(`id:'${id}'`)) for (const [f, [oldV, newV]] of Object.entries(c)) l = l.replace(`${f}:'${newV}'`, `${f}:'${oldV}'`); return l; })
  .join('\n');

check('phases array text is identical once additions/corrections are undone (line endings aside)', () => assert.equal(rewoundText, oldBlock));
check(`item count: ${oldItems.length} original + ${ADDED.length} added = ${newItems.length}`, () => assert.equal(newItems.length, oldItems.length + ADDED.length));
check('added items are exactly the expected ids, each with a title, year and stream', () => {
  const added = newItems.filter(i => !oldItems.some(o => o.id === i.id));
  assert.deepEqual(added.map(i => i.id).sort(), [...ADDED].sort());
  added.forEach(i => { assert.ok(i.title && i.year && Array.isArray(i.stream), i.id); });
});
check('same phases (id, label, fullLabel, accent, era, order)', () =>
  assert.deepEqual(newPhases.map(({ items, ...rest }) => rest), oldPhases.map(({ items, ...rest }) => rest)));
check('every ORIGINAL item deep-equal and in the same relative order (id, type, title, year, note, stream)', () => assert.deepEqual(rewound, oldItems));
check('corrections touch only the listed fields', () => {
  for (const [id, c] of Object.entries(CHANGED)) {
    const o = oldItems.find(i => i.id === id), n = newItems.find(i => i.id === id);
    const diff = Object.keys(n).filter(k => JSON.stringify(n[k]) !== JSON.stringify(o[k]));
    assert.deepEqual(diff.sort(), Object.keys(c).sort(), id);
    for (const [f, [oldV, newV]] of Object.entries(c)) { assert.equal(o[f], oldV); assert.equal(n[f], newV); }
  }
});
check('no item moved to another phase', () => {
  const where = new Map(oldItems.map(i => [i.id, i.phase]));
  newItems.filter(i => where.has(i.id)).forEach(i => assert.equal(i.phase, where.get(i.id), `${i.id} moved`));
});
check('no duplicate ids', () => assert.equal(new Set(newItems.map(i => i.id)).size, newItems.length));

const titlesFile = path.join(ROOT, 'titles-before.txt');
if (fs.existsSync(titlesFile)) {
  const before = fs.readFileSync(titlesFile, 'utf8').split('\n').filter(Boolean);
  check(`titles-before.txt: all ${before.length} original titles still present, unchanged, same order`, () => assert.deepEqual(newItems.filter(i => !ADDED.includes(i.id)).map(i => i.title), before));
  check('titles-before.txt matches the original on main too', () => assert.deepEqual(oldItems.map(i => i.title), before));
}

check('localStorage progress key unchanged', () => {
  const key = h => (h.match(/const STORAGE_KEY = '([^']+)'/) || [])[1];
  assert.equal(key(newHtml), 'marvel-watchlist-v3');
  assert.equal(key(newHtml), key(oldHtml));
});

console.log(failed ? `\n${failed} CHECK(S) FAILED` : '\nAll checks passed: no original title was removed, renamed or reordered; only the listed additions and year corrections differ.');
process.exit(failed ? 1 : 0);
