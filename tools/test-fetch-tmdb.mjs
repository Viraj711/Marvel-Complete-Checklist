#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   test-fetch-tmdb.mjs — tests tools/fetch-tmdb.mjs against a
   MOCK TMDB server. No network, no API key needed.

   Run:  node tools/test-fetch-tmdb.mjs
════════════════════════════════════════════════════════ */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/* ── fake TMDB database ── */
const ep = (season, n, air, runtime) => ({ episode_number: n, season_number: season, air_date: air, runtime });
const eps = (season, count, year, runtime) => Array.from({ length: count }, (_, i) => ep(season, i + 1, `${typeof year === 'function' ? year(i) : year}-0${1 + (i % 9)}-01`, runtime));

const DB = {
  movie: {
    1726: { id: 1726, title: 'Iron Man', release_date: '2008-04-30', poster_path: '/ironman.jpg', backdrop_path: '/ironman-bd.jpg', overview: 'Tony Stark builds a suit. '.repeat(30), runtime: 126 },
    1771: { id: 1771, title: 'Captain America: The First Avenger', release_date: '2011-07-22', poster_path: '/cap.jpg', backdrop_path: null, overview: 'WW2.', runtime: 124 },
    900:  { id: 900,  title: 'Punisher: War Zone', release_date: '2008-12-05', poster_path: null, backdrop_path: null, overview: '', runtime: null },
    902:  { id: 902,  title: 'Spider-Man', release_date: '2002-05-01', poster_path: '/sm02.jpg', backdrop_path: null, overview: 'Raimi.', runtime: 121 },
    903:  { id: 903,  title: 'Marvel One-Shot: Item 47', release_date: '2012-09-25', poster_path: '/item47.jpg', backdrop_path: null, overview: 'Short.', runtime: 9 },
    901:  { id: 901,  title: 'The Fantastic Four', release_date: '1994-01-01', poster_path: '/ff94.jpg', backdrop_path: null, overview: 'Corman.', runtime: 90 },
  },
  tv: {
    1403: { id: 1403, name: "Marvel's Agents of S.H.I.E.L.D.", first_air_date: '2013-09-24', poster_path: '/aos.jpg', backdrop_path: '/aos-bd.jpg', overview: 'Coulson.', episode_run_time: [],
            seasons: [{ season_number: 0 }, { season_number: 1 }, { season_number: 2 }, { season_number: 3 }],
            'season/1': { season_number: 1, air_date: '2013-09-24', poster_path: '/aos-s1.jpg', overview: 'Season one.', episodes: eps(1, 22, 2013, 43) },
            'season/2': { season_number: 2, air_date: '2014-09-23', poster_path: '/aos-s2.jpg', overview: '', episodes: eps(2, 22, i => (i < 10 ? 2014 : 2015), 43) },
            'season/3': { season_number: 3, air_date: '2015-09-29', poster_path: null, overview: '', episodes: eps(3, 22, 2015, 43) } },
    2001: { id: 2001, name: 'Spider-Man', first_air_date: '1994-11-19', poster_path: '/sm94.jpg', backdrop_path: null, overview: '90s.', episode_run_time: [22], seasons: [{ season_number: 1 }],
            'season/1': { season_number: 1, air_date: '1994-11-19', episodes: eps(1, 5, 1994, null) } },
    2002: { id: 2002, name: 'The Incredible Hulk', first_air_date: '1996-10-04', poster_path: '/hulk96.jpg', backdrop_path: null, overview: '', episode_run_time: [], seasons: [{ season_number: 1 }],
            'season/1': { season_number: 1, air_date: '1996-10-04', episodes: eps(1, 4, 1996, 22) } },
  },
};
const MOVIE_INDEX = [
  { id: 1726, title: 'Iron Man', release_date: '2008-04-30', popularity: 90 },
  { id: 1771, title: 'Captain America: The First Avenger', release_date: '2011-07-22', popularity: 80 },
  { id: 900, title: 'Punisher: War Zone', release_date: '2008-12-05', popularity: 10 },
  { id: 901, title: 'The Fantastic Four', release_date: '1994-01-01', popularity: 5 },
  { id: 902, title: 'Spider-Man', release_date: '2002-05-01', popularity: 70 },
  { id: 903, title: 'Marvel One-Shot: Item 47', release_date: '2012-09-25', popularity: 3 },
];
const TV_INDEX = [
  { id: 1403, name: "Marvel's Agents of S.H.I.E.L.D.", first_air_date: '2013-09-24', popularity: 50 },
  { id: 2001, name: 'Spider-Man', first_air_date: '1994-11-19', popularity: 20 },
  { id: 2002, name: 'The Incredible Hulk', first_air_date: '1996-10-04', popularity: 8 },
];

/* ── mock server ── */
const calls = { keyInUrl: 0, total: 0 };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  calls.total++;
  if (url.searchParams.get('api_key') === 'TESTKEY') calls.keyInUrl++;
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let m;
  if ((m = url.pathname.match(/^\/3\/search\/(movie|tv)$/))) {
    const q = url.searchParams.get('query').toLowerCase();
    const idx = m[1] === 'movie' ? MOVIE_INDEX : TV_INDEX;
    return send(200, { results: idx.filter(r => (r.title || r.name).toLowerCase().includes(q.split(':')[0].toLowerCase().replace(/^one-shot /, ''))) });
  }
  if ((m = url.pathname.match(/^\/3\/movie\/(\d+)$/))) return DB.movie[m[1]] ? send(200, DB.movie[m[1]]) : send(404, {});
  if ((m = url.pathname.match(/^\/3\/tv\/(\d+)$/))) {
    const show = DB.tv[m[1]];
    if (!show) return send(404, {});
    const out = { ...show };
    Object.keys(out).filter(k => k.startsWith('season/')).forEach(k => delete out[k]);
    (url.searchParams.get('append_to_response') || '').split(',').filter(Boolean).forEach(k => { if (show[k]) out[k] = show[k]; });
    return send(200, out);
  }
  send(404, {});
});

/* ── fixture index.html ── */
const items = [
  { id: 'm1',  type: 'film',   title: 'Iron Man',                               year: '2008' },
  { id: 'm2',  type: 'film',   title: 'Spider-Man (Raimi)',                     year: '2002' },
  { id: 'm3',  type: 'film',   title: 'Captain America: The First Avenger',     year: '2012' },
  { id: 'm4',  type: 'film',   title: 'Punisher: War Zone',                     year: '2008' },
  { id: 'm5',  type: 'film',   title: 'Totally Unknown Movie',                  year: '2020' },
  { id: 'm6',  type: 'short',  title: 'One-Shot: Item 47',                      year: '2012' },
  { id: 'm7',  type: 'film',   title: 'The Fantastic Four (Unreleased)',        year: '1994' },
  { id: 't1',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 1 (Eps 1–7)",  year: '2013' },
  { id: 't2',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 1 (Eps 8–16)", year: '2013–2014' },
  { id: 't3',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 2 (Eps 1–19)", year: '2014–2015' },
  { id: 't4',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 2 (Finish)",   year: '2015' },
  { id: 't5',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 2",            year: '2014–2015' },
  { id: 't6',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 3",            year: '2019' },
  { id: 't7',  type: 'series', title: "Agents of S.H.I.E.L.D. — Season 3 (Eps 1–3)",  year: '2015' },
  { id: 'c1',  type: 'cartoon', title: 'Spider-Man: The Animated Series',        year: '1994–1998' },
  { id: 'c2',  type: 'cartoon', title: 'The Incredible Hulk (1996)',             year: '1996–1997' },
  { id: 'c3',  type: 'cartoon', title: 'Pryde of the X-Men (Pilot)',             year: '1989' },
  { id: 'o1',  type: 'film',   title: 'Spider-Man 2 (Raimi)',                   year: '2004' },
];
const fixtureHtml = `<!DOCTYPE html><html><body><script>
const phases = [
  { id:'x', label:'X', items: [
${items.map(i => '    ' + JSON.stringify(i)).join(',\n')}
  ]}
]; // end phases
const TMDB_DATA = /* BEGIN TMDB DATA */{}/* END TMDB DATA */;
</script></body></html>`;

/* ── run ── */
function run(args, env = {}) {
  return new Promise(resolve => execFile('node', [path.join(HERE, 'fetch-tmdb.mjs'), ...args], { env: { ...process.env, ...env }, cwd: os.tmpdir() }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
}

await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const tmp  = fs.mkdtempSync(path.join(os.tmpdir(), 'tmdbtest-'));
const html = path.join(tmp, 'index.html');
fs.writeFileSync(html, fixtureHtml);
const OV_PATH = path.join(tmp, 'overrides.json');
const env = { TMDB_API_KEY: 'TESTKEY', TMDB_API_BASE: `http://127.0.0.1:${port}/3`, TMDB_CACHE_DIR: path.join(tmp, 'cache'), TMDB_REPORT: path.join(tmp, 'report.md'), TMDB_OVERRIDES: OV_PATH };

let failed = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 3).join(' ').slice(0, 300)); } };

console.log('Without a key:');
await t('exits with a clear message and touches nothing', async () => {
  const r = await run(['--html', html], { ...env, TMDB_API_KEY: '' });
  assert.ok(r.err && /TMDB_API_KEY is not set/.test(r.stderr));
  assert.equal(fs.readFileSync(html, 'utf8'), fixtureHtml);
});

console.log('\nFull run against the mock:');
const r = await run(['--html', html], env);
if (r.err) console.log(r.stderr);
const out  = fs.readFileSync(html, 'utf8');
const data = JSON.parse(out.slice(out.indexOf('/* BEGIN TMDB DATA */') + 21, out.indexOf('/* END TMDB DATA */')));
const report = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');

await t('script succeeds', () => assert.ifError(r.err));
await t('exact title+year movie is written with poster/backdrop/runtime', () => {
  assert.equal(data.m1.poster, '/ironman.jpg'); assert.equal(data.m1.backdrop, '/ironman-bd.jpg'); assert.equal(data.m1.runtime, 126); assert.equal(data.m1.mediaType, 'movie');
});
await t('overview is trimmed to a short length', () => assert.ok(data.m1.overview.length <= 330, 'len ' + data.m1.overview.length));
await t('"(Raimi)" qualifier is ignored; matched on title + year 2002', () => assert.equal(data.m2.poster, '/sm02.jpg'));
await t('year off by one is NOT written (probable)', () => { assert.equal(data.m3, undefined); assert.match(report, /m3 — \*\*Captain America/); });
await t('exact match with no poster on TMDB is written but reported', () => { assert.equal(data.m4.poster, undefined); assert.match(report, /no poster image[\s\S]*m4/); });
await t('unknown title is reported as unmatched, not guessed', () => { assert.equal(data.m5, undefined); assert.match(report, /Unmatched[\s\S]*m5 — \*\*Totally Unknown Movie/); });
await t('"One-Shot:" prefix is stripped and matches TMDB\'s "Marvel One-Shot: …"', () => assert.equal(data.m6.poster, '/item48.jpg'.replace('48','47')));
await t('"(Unreleased)" qualifier stripped; 1994 film matches', () => assert.equal(data.m7.poster, '/ff94.jpg'));
await t('season item uses the season poster', () => assert.equal(data.t1.poster, '/aos-s1.jpg'));
await t('"Eps 1–7" runtime = 7 episodes x 43 min', () => { assert.equal(data.t1.runtime, 301); assert.equal(data.t1.episodes, 7); });
await t('"Eps 8–16" runtime = 9 episodes', () => assert.equal(data.t2.episodes, 9));
await t('"Eps 1–19" then "Finish" = remaining 3 episodes', () => { assert.equal(data.t3.episodes, 19); assert.equal(data.t4.episodes, 3); });
await t('whole-season entry that overlaps chunks gets NO runtime', () => { assert.equal(data.t5.runtime, undefined); assert.match(report, /overlap[\s\S]*t5/); });
await t('season whose air years do not fit the item year is not written', () => assert.equal(data.t6, undefined));
await t('season with no poster falls back to the show poster', () => assert.equal(data.t7.poster, '/aos.jpg'));
await t('"Spider-Man: The Animated Series" is only PROBABLE (title differs) and not written', () => { assert.equal(data.c1, undefined); assert.match(report, /c1 — \*\*Spider-Man: The Animated Series[\s\S]*Spider-Man \(1994\) \[tv 2001\]/); });
await t('"The Incredible Hulk (1996)" resolves to the TV show, not the 2008 film', () => { assert.equal(data.c2.mediaType, 'tv'); assert.equal(data.c2.tmdbId, 2002); });
await t('whole-show runtime sums episodes (4 x 22)', () => assert.equal(data.c2.runtime, 88));
await t('missing from TMDB entirely is listed', () => { assert.equal(data.c3, undefined); assert.match(report, /c3 — \*\*Pryde/); });
await t('the API key never appears in the report or index.html', () => { assert.ok(!report.includes('TESTKEY')); assert.ok(!out.includes('TESTKEY')); assert.ok(!r.stdout.includes('TESTKEY')); });
await t('key was sent as api_key for a v3 key', () => assert.ok(calls.keyInUrl > 0));
await t('phases array is byte-identical', () => assert.equal(out.slice(0, out.indexOf('const TMDB_DATA')), fixtureHtml.slice(0, fixtureHtml.indexOf('const TMDB_DATA'))));

console.log('\nOverrides:');
fs.writeFileSync(OV_PATH, JSON.stringify({ overrides: { c1: { type: 'tv', id: 2001 }, m3: { type: 'movie', id: 1771 }, c3: { none: true } } }));
const r2 = await run(['--html', html], env);
const out2 = fs.readFileSync(html, 'utf8');
const data2 = JSON.parse(out2.slice(out2.indexOf('/* BEGIN TMDB DATA */') + 21, out2.indexOf('/* END TMDB DATA */')));
const report2 = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
await t('approved override is applied', () => { assert.ifError(r2.err); assert.equal(data2.c1.poster, '/sm94.jpg'); assert.equal(data2.m3.poster, '/cap.jpg'); });
await t('series with no episode runtimes uses the show run time', () => assert.equal(data2.c1.runtime, 110));
await t('"none" override stops it being listed as unmatched', () => { assert.ok(!/Unmatched[\s\S]*c3 — /.test(report2.split('## Written')[0])); assert.match(report2, /Marked "no TMDB entry"[\s\S]*c3/); });
await t('re-run is idempotent', async () => { const r3 = await run(['--html', html], env); assert.equal(fs.readFileSync(html, 'utf8'), out2); });

await t('--dry-run leaves index.html alone', async () => {
  const before = fs.readFileSync(html, 'utf8');
  await run(['--html', html, '--dry-run', '--refresh'], env);
  assert.equal(fs.readFileSync(html, 'utf8'), before);
});

fs.rmSync(tmp, { recursive: true, force: true });
server.close();
console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
