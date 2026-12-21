#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   test-fetch-watch.mjs — tests tools/fetch-watch.mjs against a
   MOCK TMDB server. No network, no API key needed.

   Run:  node tools/test-fetch-watch.mjs
════════════════════════════════════════════════════════ */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildTitleRecord, renderBlock, writeWatchBlock, readTmdbData } from './fetch-watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let passes = 0, failures = 0;
const t = async (name, fn) => { try { await fn(); passes++; console.log('  ok   ' + name); } catch (e) { failures++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 6).join('\n       ')); } };

/* ── fake TMDB ── */
const P = (id, name, logo = `/l${id}.jpg`) => ({ provider_id: id, provider_name: name, logo_path: logo });
const DB = {
  'movie/1726': { id: 1726, external_ids: { imdb_id: 'tt0371746' }, 'watch/providers': { results: {
    IN: { link: 'x', flatrate: [P(122, 'JioHotstar')], rent: [P(192, 'YouTube')], buy: [P(192, 'YouTube')] },
    US: { flatrate: [P(337, 'Disney Plus'), P(122, 'JioHotstar')], ads: [P(300, 'Pluto TV')] },
    FR: { flatrate: [P(1, 'Ignored region')] },
  } } },
  'tv/66190': { id: 66190, external_ids: { imdb_id: 'tt5218184' }, 'watch/providers': { results: {} } },
  'movie/15257': { id: 15257, external_ids: { imdb_id: null }, 'watch/providers': { results: { IN: { free: [P(5, 'Free Thing', null)] } } } },
};
let calls = [], authSeen = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  calls.push(u.pathname + u.search); authSeen.push(u.searchParams.get('api_key') || req.headers.authorization || '');
  const rec = DB[u.pathname.replace(/^\/3\//, '')];
  if (!rec) { res.writeHead(404); return res.end('{}'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(rec));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const API = `http://127.0.0.1:${server.address().port}/3`;

/* ── pure functions ── */
console.log('\nPure functions');
await t('buildTitleRecord keeps wanted regions/buckets, dedupes, fills the provider table', () => {
  const table = {};
  const rec = buildTitleRecord(DB['movie/1726'], ['IN', 'US'], table);
  assert.equal(rec.imdb, 'tt0371746');
  assert.deepEqual(rec.IN, { s: [122], r: [192], b: [192] });
  assert.deepEqual(rec.US, { s: [337, 122], a: [300] });
  assert.equal(rec.FR, undefined);
  assert.deepEqual(table[122], { n: 'JioHotstar', l: '/l122.jpg' });
  assert.equal(Object.keys(table).length, 4);
});
await t('missing/invalid IMDb id and empty providers are simply omitted (nothing invented)', () => {
  assert.deepEqual(buildTitleRecord({ external_ids: { imdb_id: null } }, ['IN'], {}), {});
  assert.deepEqual(buildTitleRecord({ external_ids: { imdb_id: 'nm123' } }, ['IN'], {}), {});
  assert.deepEqual(buildTitleRecord(null, ['IN'], {}), {});
});
await t('renderBlock output is valid JSON and sorted (stable diffs)', () => {
  const data = { fetched: '2026-01-01', regions: ['IN'], providers: { 9: { n: 'B', l: null }, 2: { n: 'A', l: '/a.jpg' } }, titles: { 'tv:2': { imdb: 'tt2' }, 'movie:1': { imdb: 'tt1' } } };
  const txt = renderBlock(data);
  assert.deepEqual(JSON.parse(txt), data);
  assert.ok(txt.indexOf('"2"') < txt.indexOf('"9"') && txt.indexOf('movie:1') < txt.indexOf('tv:2'));
});

/* ── end to end with a temp copy of the page ── */
console.log('\nScript run');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-watch-'));
const html = path.join(tmp, 'index.html');
const PHASES = "const phases = [\n  { id: 'x', items: [ { id: 'a' } ] }\n]; // end phases\n";
fs.writeFileSync(html, `<script>\n${PHASES}const TMDB_DATA = /* BEGIN TMDB DATA */{
  "a": {"mediaType":"movie","tmdbId":1726},
  "a2": {"mediaType":"movie","tmdbId":1726},
  "b": {"mediaType":"tv","tmdbId":66190,"season":2},
  "c": {"mediaType":"movie","tmdbId":15257},
  "gone": {"mediaType":"movie","tmdbId":999}
}/* END TMDB DATA */;
const WATCH_DATA = /* BEGIN WATCH DATA */{}/* END WATCH DATA */;
</script>`);
const run = (args, env = {}) => new Promise(resolve => execFile(process.execPath, [path.join(HERE, 'fetch-watch.mjs'), '--html', html, ...args],
  { env: { ...process.env, TMDB_API_BASE: API, TMDB_CACHE_DIR: path.join(tmp, 'cache'), ...env }, timeout: 30000 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr })));
const before = fs.readFileSync(html, 'utf8');

await t('refuses to run without TMDB_API_KEY', async () => {
  const r = await run([], { TMDB_API_KEY: '' });
  assert.equal(r.code, 1); assert.match(r.stderr, /TMDB_API_KEY/);
});
await t('--dry-run writes nothing', async () => {
  const r = await run(['--dry-run'], { TMDB_API_KEY: 'k-dry' });
  assert.equal(r.code, 0, r.stderr); assert.equal(fs.readFileSync(html, 'utf8'), before);
});
await t('real run: one request per DISTINCT TMDB title (shared ids fetched once), unknown ids skipped', async () => {
  calls = [];
  const r = await run([], { TMDB_API_KEY: 'k-real', TMDB_CACHE_DIR: path.join(tmp, 'cache2') });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls.length, 4, calls.join('\n'));                    // 1726, 66190, 15257, 999(404)
  assert.ok(calls.every(c => c.includes('append_to_response=external_ids%2Cwatch%2Fproviders')));
  assert.match(r.stdout, /No IMDb id on TMDB for/);
});
const out = fs.readFileSync(html, 'utf8');
const wm = JSON.parse(out.match(/BEGIN WATCH DATA \*\/(\{[\s\S]*?\})\/\* END WATCH/)[1]);
await t('written data is correct', () => {
  assert.equal(wm.titles['movie:1726'].imdb, 'tt0371746');
  assert.deepEqual(wm.titles['movie:1726'].IN, { s: [122], r: [192], b: [192] });
  assert.equal(wm.titles['tv:66190'].imdb, 'tt5218184');
  assert.deepEqual(wm.titles['movie:15257'], { IN: { f: [5] } });     // no IMDb id → none stored
  assert.equal(wm.titles['movie:999'], undefined);
  assert.deepEqual(wm.regions, ['IN', 'US', 'GB', 'CA', 'AU']);
});
await t('everything outside the WATCH block is byte-identical (phases + TMDB data untouched)', () => {
  const strip = h => h.replace(/\/\* BEGIN WATCH DATA \*\/[\s\S]*?\/\* END WATCH DATA \*\//, '');
  assert.equal(strip(out), strip(before));
});
await t('the API key is never written to the page or the cache', () => {
  assert.ok(!out.includes('k-real'));
  for (const f of fs.readdirSync(path.join(tmp, 'cache2'))) assert.ok(!fs.readFileSync(path.join(tmp, 'cache2', f), 'utf8').includes('k-real'), f);
});
await t('v4 read tokens are sent as a Bearer header, not in the URL', async () => {
  authSeen = []; calls = [];
  const tok = 'eyJ' + 'a'.repeat(80);
  const r = await run(['--dry-run'], { TMDB_API_KEY: tok, TMDB_CACHE_DIR: path.join(tmp, 'cache3') });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(authSeen.every(a => a === 'Bearer ' + tok));
  assert.ok(calls.every(c => !c.includes('api_key')));
});
await t('re-running is idempotent (same block, apart from nothing changing)', async () => {
  const r = await run([], { TMDB_API_KEY: 'k-real', TMDB_CACHE_DIR: path.join(tmp, 'cache2') });
  assert.equal(r.code, 0, r.stderr);
  const again = fs.readFileSync(html, 'utf8');
  assert.equal(again.replace(/"fetched": "[^"]+"/, ''), out.replace(/"fetched": "[^"]+"/, ''));
});

server.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : '\nAll passed');
process.exit(failures ? 1 : 0);
