#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   fetch-watch.mjs — LOCAL SCRIPT (not loaded by the site)

   For every title that already has a TMDB id (see fetch-tmdb.mjs)
   this fetches:
     • its IMDb id          (TMDB external ids)
     • where to watch       (TMDB watch providers; the data behind
                             it is supplied by JustWatch)
   and writes them into the generated block of index.html that sits
   between the comment markers "BEGIN WATCH DATA" and "END WATCH DATA"
   (see const WATCH_DATA).

   Nothing is matched or guessed here: it only uses the TMDB ids that
   are already stored in index.html. It never touches `phases`.

   Availability changes over time, so re-run it whenever you want
   fresh data:

     export TMDB_API_KEY=...        # v3 API key OR v4 read token
     node tools/fetch-watch.mjs [--dry-run] [--refresh] [--regions IN,US,GB,CA,AU] [--html path]

   The key is read from the environment only; it is never written to
   disk (the raw-response cache in tools/.cache holds API responses,
   not the key).
════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeClient } from './fetch-tmdb.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BEGIN_W = '/* BEGIN WATCH DATA */';
const END_W   = '/* END WATCH DATA */';
const BEGIN_T = '/* BEGIN TMDB DATA */';
const END_T   = '/* END TMDB DATA */';

/* TMDB's buckets → the short keys stored in the site:
   s = included with a subscription ("flatrate"), f = free, a = free with ads, r = rent, b = buy */
const BUCKETS = { flatrate: 's', free: 'f', ads: 'a', rent: 'r', buy: 'b' };
export const DEFAULT_REGIONS = ['IN', 'US', 'GB', 'CA', 'AU'];

/* ── pure: turn one TMDB response into the compact record we store ── */
export function buildTitleRecord(resp, regions, providerTable) {
  const rec = {};
  const imdb = resp && resp.external_ids && resp.external_ids.imdb_id;
  if (imdb && /^tt\d+$/.test(imdb)) rec.imdb = imdb;
  const results = (resp && resp['watch/providers'] && resp['watch/providers'].results) || {};
  for (const region of regions) {
    const r = results[region];
    if (!r) continue;
    const entry = {};
    for (const [bucket, key] of Object.entries(BUCKETS)) {
      const list = Array.isArray(r[bucket]) ? r[bucket] : [];
      const ids = [];
      for (const p of list) {
        if (!p || !p.provider_id || !p.provider_name) continue;
        if (!providerTable[p.provider_id]) providerTable[p.provider_id] = { n: p.provider_name, l: p.logo_path || null };
        if (!ids.includes(p.provider_id)) ids.push(p.provider_id);
      }
      if (ids.length) entry[key] = ids;
    }
    if (Object.keys(entry).length) rec[region] = entry;
  }
  return rec;
}

/* ── pure: render the block text (one title per line so diffs stay readable) ── */
export function renderBlock(data) {
  const prov = Object.keys(data.providers).sort((a, b) => a - b).map(id => `    "${id}": ${JSON.stringify(data.providers[id])}`).join(',\n');
  const titles = Object.keys(data.titles).sort().map(k => `    ${JSON.stringify(k)}: ${JSON.stringify(data.titles[k])}`).join(',\n');
  return `{\n  "fetched": ${JSON.stringify(data.fetched)},\n  "regions": ${JSON.stringify(data.regions)},\n  "providers": {\n${prov}\n  },\n  "titles": {\n${titles}\n  }\n}`;
}

export function readTmdbData(html) {
  const a = html.indexOf(BEGIN_T), b = html.indexOf(END_T);
  if (a < 0 || b < a) throw new Error('Could not find the TMDB DATA block in index.html');
  return JSON.parse(html.slice(a + BEGIN_T.length, b));
}

export function writeWatchBlock(html, data) {
  const a = html.indexOf(BEGIN_W), b = html.indexOf(END_W);
  if (a < 0 || b < a) throw new Error('Could not find the WATCH DATA markers in index.html');
  return html.slice(0, a + BEGIN_W.length) + renderBlock(data) + html.slice(b);
}

async function main() {
  const args = process.argv.slice(2);
  const flag = n => args.includes(n);
  const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const dry = flag('--dry-run'), refresh = flag('--refresh');
  const file = path.resolve(arg('--html', path.join(HERE, '..', 'index.html')));
  const regions = (arg('--regions', DEFAULT_REGIONS.join(',')) || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);

  const key = process.env.TMDB_API_KEY;
  if (!key) { console.error('Set TMDB_API_KEY first (export TMDB_API_KEY=...). It is read from the environment only.'); process.exit(1); }

  const html = fs.readFileSync(file, 'utf8');
  const tmdb = readTmdbData(html);
  const keys = new Map();   // "movie:123" → [item ids]
  for (const [itemId, t] of Object.entries(tmdb)) {
    if (!t || !t.tmdbId || !t.mediaType) continue;
    const k = `${t.mediaType}:${t.tmdbId}`;
    if (!keys.has(k)) keys.set(k, []);
    keys.get(k).push(itemId);
  }
  console.log(`${Object.keys(tmdb).length} items with TMDB data → ${keys.size} distinct TMDB titles. Regions: ${regions.join(', ')}`);

  const client = makeClient({ key, refresh });
  const providers = {}, titles = {}, missingImdb = [];
  let n = 0;
  for (const [k, ids] of keys) {
    const [media, id] = k.split(':');
    const resp = await client.get(`/${media}/${id}`, { append_to_response: 'external_ids,watch/providers' });
    if (!resp) { console.warn(`  ! TMDB has no ${k} (used by ${ids.join(', ')})`); continue; }
    titles[k] = buildTitleRecord(resp, regions, providers);
    if (!titles[k].imdb) missingImdb.push(`${k} (${ids.join(', ')})`);
    if (++n % 25 === 0) console.log(`  ${n}/${keys.size}`);
  }

  const data = { fetched: new Date().toISOString().slice(0, 10), regions, providers, titles };
  const withImdb = Object.values(titles).filter(t => t.imdb).length;
  const perRegion = Object.fromEntries(regions.map(r => [r, Object.values(titles).filter(t => t[r] && t[r].s).length]));
  console.log(`\nIMDb id:    ${withImdb} / ${Object.keys(titles).length} titles`);
  console.log(`Streaming (subscription) per region: ${regions.map(r => `${r} ${perRegion[r]}`).join(' · ')}`);
  console.log(`Providers:  ${Object.keys(providers).length} distinct`);
  if (missingImdb.length) console.log(`No IMDb id on TMDB for:\n  ${missingImdb.join('\n  ')}`);
  console.log(`API calls:  ${client.requests()}${dry ? '   (dry run: index.html untouched)' : ''}`);
  if (dry) return;
  fs.writeFileSync(file, writeWatchBlock(html, data));
  console.log('Written to ' + path.relative(process.cwd(), file));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('\nFAILED: ' + e.message); process.exit(1); });
}
