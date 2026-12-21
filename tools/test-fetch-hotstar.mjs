#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   test-fetch-hotstar.mjs — tests tools/fetch-hotstar.mjs against a
   MOCK sitemap server. No network needed.

   Run:  node tools/test-fetch-hotstar.mjs
════════════════════════════════════════════════════════ */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { slugify, baseTitle, candidateSlugs, indexUrls, matchItem } from './fetch-hotstar.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let passes = 0, failures = 0;
const t = async (name, fn) => { try { await fn(); passes++; console.log('  ok   ' + name); } catch (e) { failures++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 6).join('\n       ')); } };
const sm = urls => `<?xml version="1.0"?><urlset>${urls.map(u => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

/* ── fake sitemaps ── */
const O = 'https://www.hotstar.com';
const FILES = {
  '/in/new-sitemap.xml': `<sitemapindex>${['MOVIE-1', 'SHOWS-1', 'MOVIE_WATCH_PAGES-1', 'EPISODE-1'].map(n => `<sitemap><loc>${O}/in/new-sitemap-${n}.xml</loc></sitemap>`).join('')}</sitemapindex>`,
  '/in/new-sitemap-MOVIE-1.xml': sm([`${O}/in/movies/iron-man/1660000038`, `${O}/in/movies/thor/1660000044`, `${O}/in/movies/thor/1000000001`,  // "thor" is ambiguous
    `${O}/in/movies/spider-man-2002/1271668105`, `${O}/in/movies/fantastic-four/1770001020`, `${O}/in/movies/no-watch-page/1111`]),
  '/in/new-sitemap-SHOWS-1.xml': sm([`${O}/in/shows/marvel-s-daredevil/1260091261`, `${O}/in/shows/loki/1260063451`, `${O}/in/shows/spider-man/1260014892`]),
  '/in/new-sitemap-MOVIE_WATCH_PAGES-1.xml': sm([`${O}/in/movies/iron-man/1660000038/watch`, `${O}/in/movies/spider-man-2002/1271668105/watch`, `${O}/in/movies/fantastic-four/1770001020/watch`]),
};
let hits = [];
const server = http.createServer((req, res) => {
  hits.push(req.url);
  if (FILES[req.url]) { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(FILES[req.url]); }
  res.writeHead(404); res.end('Not found');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
// the index above lists https://www.hotstar.com/... — the script rewrites the origin to BASE
const it = (id, type, title, year) => ({ id, type, title, year });

console.log('\nPure functions');
await t('slugify / baseTitle', () => {
  assert.equal(slugify("Marvel's Iron Man & Hulk: Heroes United"), 'marvel-s-iron-man-and-hulk-heroes-united');
  assert.equal(baseTitle('Agents of S.H.I.E.L.D. — Season 5 (Eps 1–19)'), 'Agents of S.H.I.E.L.D.');
  assert.equal(baseTitle('Special: The Punisher — One Last Kill'), 'The Punisher — One Last Kill');
  assert.equal(baseTitle('Spider-Man (Raimi)'), 'Spider-Man');
});
await t('candidateSlugs: year first, then plain, "marvel-s-" in the safe tier; loosened forms only in the loose tier', () => {
  const c = candidateSlugs(it('x', 'series', 'Daredevil — Season 1', '2015'));
  assert.deepEqual(c.safe, ['daredevil-2015', 'daredevil', 'marvel-s-daredevil-2015', 'marvel-s-daredevil']);
  assert.deepEqual(c.loose, []);
  const m = candidateSlugs(it('x', 'cartoon', "Marvel's Spider-Man (2017)", '2017–2020'));
  assert.ok(!m.safe.includes('spider-man') && !m.loose.includes('spider-man'), 'never reduces "Marvel\'s Spider-Man (2017)" to the unrelated "spider-man"');
  assert.ok(m.loose.includes('marvel-s-spider-man'));
});

console.log('\nMatching');
const index = {
  movies: indexUrls(FILES['/in/new-sitemap-MOVIE-1.xml'].match(/https[^<]+/g), 'movies'),
  shows: indexUrls(FILES['/in/new-sitemap-SHOWS-1.xml'].match(/https[^<]+/g), 'shows'),
};
await t('exact match', () => assert.deepEqual(matchItem(it('a', 'film', 'Iron Man', '2008'), index).path, '/in/movies/iron-man/1660000038'));
await t('year-suffixed slug', () => assert.equal(matchItem(it('a', 'film', 'Spider-Man (Raimi)', '2002'), index).path, '/in/movies/spider-man-2002/1271668105'));
await t('"Marvel\'s …" form is accepted as exact', () => assert.equal(matchItem(it('a', 'series', 'Daredevil — Season 2', '2016'), index).status, 'match'));
await t('same name on two pages → ambiguous, never guessed', () => assert.equal(matchItem(it('a', 'film', 'Thor', '2011'), index).status, 'ambiguous'));
await t('loosened title → only "probable", not applied', () => {
  assert.equal(matchItem(it('a', 'film', 'Fantastic Four (Fant4stic)', '2015'), index).status, 'probable');
});
await t('a different show that merely shares part of the name is NOT matched', () => {
  assert.equal(matchItem(it('a', 'cartoon', "Marvel's Spider-Man (2017)", '2017–2020'), index).status, 'none');   // index has only the 1990s "spider-man"
});
await t('movies are looked up in movies, series/cartoons in shows (no cross-type collisions)', () => {
  assert.equal(matchItem(it('a', 'film', 'Loki', '2021'), index).status, 'none');
  assert.equal(matchItem(it('a', 'series', 'Loki — Season 1', '2021'), index).path, '/in/shows/loki/1260063451');
});
await t('unknown → none; overrides win', () => {
  assert.equal(matchItem(it('a', 'film', 'Nothing Here', '2020'), index).status, 'none');
  assert.equal(matchItem(it('a', 'film', 'Nothing Here', '2020'), index, { a: { path: '/in/movies/x/1' } }).path, '/in/movies/x/1');
  assert.equal(matchItem(it('a', 'film', 'Thor', '2011'), index, { a: { none: true } }).status, 'skipped');
});

console.log('\nScript run');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-hotstar-'));
const html = path.join(tmp, 'index.html');
const ITEMS = [it('f1', 'film', 'Iron Man', '2008'), it('f2', 'film', 'Thor', '2011'), it('s1', 'series', 'Daredevil — Season 1', '2015'), it('f3', 'film', 'Fantastic Four (Fant4stic)', '2015'), it('f4', 'film', 'Not On JH', '2010'), it('f5', 'film', 'Elsewhere', '2012')];
const tm = Object.fromEntries(ITEMS.map((i, n) => [i.id, { mediaType: i.type === 'film' ? 'movie' : 'tv', tmdbId: 100 + n }]));
const watch = { titles: Object.fromEntries(ITEMS.map((i, n) => [`${tm[i.id].mediaType}:${100 + n}`, i.id === 'f5' ? { IN: { s: [8] } } : { IN: { s: [2336] } }])) };   // f5 is not on JioHotstar
fs.writeFileSync(html, `<script>
const phases = [
  { id: 'p', items: [ ${ITEMS.map(i => JSON.stringify(i).replace(/"(\w+)":/g, '$1:')).join(',\n')} ] }
]; // end phases
const TMDB_DATA = /* BEGIN TMDB DATA */${JSON.stringify(tm)}/* END TMDB DATA */;
const WATCH_DATA = /* BEGIN WATCH DATA */${JSON.stringify(watch)}/* END WATCH DATA */;
const HOTSTAR_DATA = /* BEGIN HOTSTAR DATA */{}/* END HOTSTAR DATA */;
</script>`);
const before = fs.readFileSync(html, 'utf8');
const run = (args, env = {}, file = html) => new Promise(resolve => execFile(process.execPath, [path.join(HERE, 'fetch-hotstar.mjs'), '--html', file, ...args],
  { env: { ...process.env, HOTSTAR_BASE: BASE, TMDB_CACHE_DIR: path.join(tmp, 'cache'), HOTSTAR_REPORT: path.join(tmp, 'report.md'), HOTSTAR_OVERRIDES: path.join(tmp, 'ov.json'), ...env }, timeout: 30000 },
  (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr })));

await t('--dry-run writes nothing to the page', async () => {
  const r = await run(['--dry-run']); assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(fs.readFileSync(html, 'utf8'), before);
});
await t('only the sitemaps are requested (never /search, never a title page)', () => {
  assert.ok(hits.length > 0 && hits.every(u => /^\/in\/new-sitemap(-[A-Z_]+-\d+)?\.xml$/.test(u)), hits.join('\n'));
});
await t('real run writes exact matches only; uses /watch for movies that have one', async () => {
  const r = await run([]); assert.equal(r.code, 0, r.stderr + r.stdout);
  const out = fs.readFileSync(html, 'utf8');
  const hs = JSON.parse(out.match(/BEGIN HOTSTAR DATA \*\/(\{[\s\S]*?\})\/\* END HOTSTAR/)[1]);
  assert.deepEqual(hs.links, { f1: '/in/movies/iron-man/1660000038/watch', s1: '/in/shows/marvel-s-daredevil/1260091261' });   // f2 ambiguous, f3 probable, f4 none, f5 not on JioHotstar
  const strip = h => h.replace(/\/\* BEGIN HOTSTAR DATA \*\/[\s\S]*?\/\* END HOTSTAR DATA \*\//, '');
  assert.equal(strip(out), strip(before), 'everything outside the block must be untouched');
});
await t('the report lists probable + ambiguous + not-found with ready-to-copy override lines', () => {
  const rep = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
  assert.match(rep, /f3 — Fantastic Four \(Fant4stic\).*fantastic-four\/1770001020/);
  assert.match(rep, /"f3": \{ "path": "\/in\/movies\/fantastic-four\/1770001020" \}/);
  assert.match(rep, /f2 — Thor: "thor" matches several pages/);
  assert.match(rep, /f4 — Not On JH/);
  assert.ok(!/Elsewhere/.test(rep), 'titles not on JioHotstar are not considered');
});
await t('an approved override is applied on the next run', async () => {
  fs.writeFileSync(path.join(tmp, 'ov.json'), JSON.stringify({ overrides: { f3: { path: '/in/movies/fantastic-four/1770001020' } } }));
  const r = await run([]); assert.equal(r.code, 0, r.stderr + r.stdout);
  const hs = JSON.parse(fs.readFileSync(html, 'utf8').match(/BEGIN HOTSTAR DATA \*\/(\{[\s\S]*?\})\/\* END HOTSTAR/)[1]);
  assert.equal(hs.links.f3, '/in/movies/fantastic-four/1770001020/watch');
});
await t('refuses to run before the watch data exists', async () => {
  const bad = path.join(tmp, 'bad.html'); fs.writeFileSync(bad, before.replace(/\/\* BEGIN WATCH DATA \*\/[\s\S]*?\/\* END WATCH DATA \*\//, '/* BEGIN WATCH DATA */{}/* END WATCH DATA */'));
  const r = await run([], { }, bad); assert.equal(r.code, 1); assert.match(r.stderr, /fetch-watch/);
});

server.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : '\nAll passed');
process.exit(failures ? 1 : 0);
