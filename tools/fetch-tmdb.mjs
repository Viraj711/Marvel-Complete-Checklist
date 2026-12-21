#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   fetch-tmdb.mjs — ONE-TIME LOCAL SCRIPT (not loaded by the site)

   Finds a TMDB poster / backdrop / overview / runtime for every
   item in index.html and writes the result into the generated
   block of index.html that sits between the comment markers
   "BEGIN TMDB DATA" and "END TMDB DATA" (see const TMDB_DATA).

   It never edits the `phases` array. Items are matched on
   normalised title + year + media type (movie vs TV). Only EXACT
   matches are written. Anything uncertain or missing is listed in
   tools/tmdb-report.md and left without a poster until you approve
   it in tools/tmdb-overrides.json. Nothing is guessed.

   Usage:
     export TMDB_API_KEY=...        # v3 API key OR v4 read token
     node tools/fetch-tmdb.mjs [--dry-run] [--refresh] [--only id1,id2]

   The key is read from the environment only. It is never written to
   disk, to index.html, or to the report. Raw API responses are cached
   in tools/.cache/ (git-ignored) so re-runs are fast.
════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE         = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML = path.join(HERE, '..', 'index.html');
const CACHE_DIR    = process.env.TMDB_CACHE_DIR || path.join(HERE, '.cache');
const REPORT_PATH  = process.env.TMDB_REPORT    || path.join(HERE, 'tmdb-report.md');
const OVERRIDES    = process.env.TMDB_OVERRIDES || path.join(HERE, 'tmdb-overrides.json');
const API_BASE     = (process.env.TMDB_API_BASE || 'https://api.themoviedb.org/3').replace(/\/$/, '');

const BEGIN = '/* BEGIN TMDB DATA */';
const END   = '/* END TMDB DATA */';

/* ════════════════════════════════════════════════════════
   READ THE ITEMS OUT OF index.html (read-only)
════════════════════════════════════════════════════════ */
export function extractPhases(html) {
  const m = html.match(/const phases = (\[[\s\S]*?\n\]); \/\/ end phases/);
  if (!m) throw new Error('Could not find the phases array in index.html');
  return vm.runInNewContext('(' + m[1] + ')', Object.create(null), { timeout: 2000 });
}

/* ════════════════════════════════════════════════════════
   TITLE PARSING + NORMALISING
════════════════════════════════════════════════════════ */
export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\bmarvel(?:['’]s)?\b/g, ' ')
    .replace(/\bone[- ]shot\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function dice(a, b) {
  const A = new Set(a.split(' ').filter(Boolean));
  const B = new Set(b.split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  A.forEach(t => { if (B.has(t)) hit++; });
  return (2 * hit) / (A.size + B.size);
}

export function firstYear(y) {
  const m = String(y || '').match(/\d{4}/);
  return m ? +m[0] : null;
}

/* Splits "Agents of S.H.I.E.L.D. — Season 3 (Eps 1–19)" into
   { base, season, eps:[1,19], finish }, and strips qualifiers such as
   "(Raimi)", "(Animated Film)", "One-Shot:" so the base title can be
   compared with TMDB's. */
export function parseTitle(raw) {
  let t = String(raw);
  let season = null, eps = null, finish = false;

  let m = t.match(/\s*[—–-]\s*Season\s+(\d+)\s*(?:\(([^)]*)\))?\s*$/i)
       || t.match(/\s*\(Season\s+(\d+)\)\s*$/i);
  if (m) {
    season = +m[1];
    const extra = m[2] || '';
    t = t.slice(0, m.index);
    const e = extra.match(/Eps?\s*(\d+)\s*[–-]\s*(\d+)/i);
    if (e) eps = [+e[1], +e[2]];
    if (/finish/i.test(extra)) finish = true;
  }

  t = t.replace(/\s*\(Part 1\)\s*$/i, '')
       .replace(/\s*\(Part (\d+)\)\s*$/i, ': Part $1')
       .replace(/\s*\((Raimi|Webb|Fox|Netflix|MTV|Pilot|Unreleased|Animated Film|Film|Animated|Fant4stic|\d{4})\)/gi, '')
       .replace(/^(One-Shot|Special Presentation|Special):\s*/i, '')
       .replace(/\s+/g, ' ')
       .trim();

  return { base: t, season, eps, finish };
}

export function expectedMedia(item, parsed) {
  if (parsed.season != null) return 'tv';
  if (item.type === 'series') return 'tv';
  if (item.type === 'film' || item.type === 'short') return 'movie';
  if (/\((Animated )?Film\)|\bPilot\b|\bSpecial\b/i.test(item.title)) return 'movie';
  return 'tv';
}

/* ════════════════════════════════════════════════════════
   TMDB CLIENT (key from env, cached, polite to rate limits)
════════════════════════════════════════════════════════ */
export function makeClient({ key, refresh }) {
  const isBearer = /^eyJ/.test(key) && key.length > 60;
  const memo = new Map();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let requests = 0;

  async function get(endpoint, params = {}) {
    const qs = new URLSearchParams({ language: 'en-US', ...params });
    const cacheName = (endpoint + '?' + qs.toString()).replace(/[^a-z0-9._-]+/gi, '_').slice(0, 180) + '.json';
    const cachePath = path.join(CACHE_DIR, cacheName);
    if (memo.has(cachePath)) return memo.get(cachePath);

    const job = (async () => {
      if (!refresh && fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const headers = { accept: 'application/json' };
      const url = new URL(API_BASE + endpoint);
      qs.forEach((v, k) => url.searchParams.set(k, v));
      if (isBearer) headers.authorization = 'Bearer ' + key; else url.searchParams.set('api_key', key);

      for (let attempt = 0; attempt < 5; attempt++) {
        requests++;
        let res;
        try { res = await fetch(url, { headers }); }
        catch (e) { if (attempt === 4) throw new Error(`Network error for ${endpoint}: ${e.message}`); await sleep(500 * 2 ** attempt); continue; }
        if (res.status === 429) { await sleep((+res.headers.get('retry-after') || 2) * 1000); continue; }
        if (res.status === 401) throw new Error('TMDB rejected the API key (401). Check TMDB_API_KEY.');
        if (res.status === 404) return null;
        if (!res.ok) { if (attempt === 4) throw new Error(`TMDB ${res.status} for ${endpoint}`); await sleep(500 * 2 ** attempt); continue; }
        const json = await res.json();
        fs.writeFileSync(cachePath, JSON.stringify(json));
        return json;
      }
      throw new Error('Gave up on ' + endpoint);
    })();
    memo.set(cachePath, job);
    return job;
  }

  return {
    get,
    requests: () => requests,
    search: (media, query) => get(`/search/${media}`, { query, include_adult: 'false', page: '1' }).then(r => (r && r.results) || []),
    movie:  id => get(`/movie/${id}`),
    show:   id => get(`/tv/${id}`),
    /* all seasons of a show, 20 per request (TMDB's append_to_response limit) */
    async seasons(id, seasonNumbers) {
      const out = {};
      for (let i = 0; i < seasonNumbers.length; i += 20) {
        const chunk = seasonNumbers.slice(i, i + 20);
        const r = await get(`/tv/${id}`, { append_to_response: chunk.map(n => 'season/' + n).join(',') });
        chunk.forEach(n => { if (r && r['season/' + n]) out[n] = r['season/' + n]; });
      }
      return out;
    },
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ════════════════════════════════════════════════════════
   CANDIDATE SCORING
════════════════════════════════════════════════════════ */
function scoreCandidate(c, media, parsed, year) {
  const names = (media === 'movie' ? [c.title, c.original_title] : [c.name, c.original_name]).filter(Boolean);
  const date  = media === 'movie' ? c.release_date : c.first_air_date;
  const cy    = date ? +String(date).slice(0, 4) : null;
  const target = norm(parsed.base);
  const exact = names.some(n => norm(n) === target);
  const sim   = Math.max(0, ...names.map(n => dice(norm(n), target)));
  return {
    id: c.id, media, name: names[0] || '?', year: cy, exact, sim,
    yearDelta: year != null && cy != null ? cy - year : null,
    popularity: c.popularity || 0,
  };
}

const describe = s => `${s.name} (${s.year ?? 'n/a'}) [${s.media} ${s.id}]`;

/* ════════════════════════════════════════════════════════
   MATCH ONE ITEM → { status, ... }
   status: 'confident' | 'probable' | 'unmatched' | 'override' | 'skipped'
════════════════════════════════════════════════════════ */
export async function matchItem(item, client, overrides) {
  const parsed   = parseTitle(item.title);
  const year     = firstYear(item.year);
  const expected = expectedMedia(item, parsed);
  const base     = { item, parsed, year, expected };

  const ov = overrides[item.id];
  if (ov) {
    if (ov.none) return { ...base, status: 'skipped', reason: 'Marked as "no TMDB entry" in tmdb-overrides.json' };
    return { ...base, status: 'override', media: ov.type, id: ov.id, season: ov.season ?? parsed.season };
  }

  const queries = [parsed.base];
  if (parsed.base.includes(':')) queries.push(parsed.base.split(':')[0].trim());

  const scored = [];
  for (const media of expected === 'movie' ? ['movie', 'tv'] : ['tv', 'movie']) {
    const seen = new Set();
    for (const q of queries) {
      for (const c of await client.search(media, q)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        scored.push(scoreCandidate(c, media, parsed, year));
      }
    }
  }
  const inType = scored.filter(s => s.media === expected);
  const other  = scored.filter(s => s.media !== expected);

  /* ── seasons: the title picks the show, the season's air dates verify the year ── */
  if (parsed.season != null) {
    const exact = inType.filter(s => s.exact).slice(0, 4);
    const verdicts = [];
    for (const s of exact) {
      const sd = (await client.seasons(s.id, [parsed.season]))[parsed.season];
      if (!sd) continue;
      const years = (sd.episodes || []).map(e => e.air_date && +e.air_date.slice(0, 4)).filter(Boolean);
      if (sd.air_date) years.push(+sd.air_date.slice(0, 4));
      if (!years.length || year == null) { verdicts.push({ s, fit: 'unknown' }); continue; }
      const lo = Math.min(...years), hi = Math.max(...years);
      verdicts.push({ s, fit: year >= lo && year <= hi ? 'exact' : (year >= lo - 1 && year <= hi + 1 ? 'near' : 'no') });
    }
    const good = verdicts.filter(v => v.fit === 'exact');
    if (good.length === 1) return { ...base, status: 'confident', media: 'tv', id: good[0].s.id, season: parsed.season, matched: describe(good[0].s) };
    const near = verdicts.filter(v => v.fit === 'exact' || v.fit === 'near');
    if (near.length) return { ...base, status: 'probable', reason: good.length > 1 ? 'More than one show matches the title and season year' : 'Season year is off by one', candidates: near.map(v => v.s) };
    return { ...base, status: 'unmatched', reason: exact.length ? 'Show found but season/year does not fit' : 'No TV show with this exact title', candidates: inType.slice(0, 3), otherType: other.filter(o => o.exact || o.sim >= 0.6).slice(0, 2) };
  }

  /* ── movies and whole shows: title + year + type ── */
  const exactYear = inType.filter(s => s.exact && s.yearDelta === 0);
  if (exactYear.length === 1) return { ...base, status: 'confident', media: expected, id: exactYear[0].id, matched: describe(exactYear[0]) };
  if (exactYear.length > 1)   return { ...base, status: 'probable', reason: 'More than one result has this exact title and year', candidates: exactYear.slice(0, 3) };

  const probable = inType
    .filter(s => (s.exact && s.yearDelta != null && Math.abs(s.yearDelta) <= 1) || (s.exact && year == null) || (s.sim >= 0.6 && s.yearDelta === 0))
    .sort((a, b) => (b.exact - a.exact) || (b.sim - a.sim) || (b.popularity - a.popularity));
  if (probable.length) {
    const why = probable[0].exact ? (year == null ? 'No year in the checklist to verify against' : 'Exact title, year differs by one') : 'Similar title, same year';
    return { ...base, status: 'probable', reason: why, candidates: probable.slice(0, 3) };
  }
  return {
    ...base, status: 'unmatched',
    reason: other.some(o => o.exact && o.yearDelta === 0) ? `Only found as ${other[0].media === 'movie' ? 'a movie' : 'a TV show'}, expected ${expected === 'movie' ? 'a movie' : 'a TV show'}` : 'No close match',
    candidates: inType.slice(0, 3),
    otherType: other.filter(o => o.exact || o.sim >= 0.6).slice(0, 2),
  };
}

/* ════════════════════════════════════════════════════════
   TURN A MATCH INTO THE RECORD STORED IN index.html
════════════════════════════════════════════════════════ */
const TRIM = 320;
function shortOverview(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= TRIM) return t;
  const cut = t.slice(0, TRIM);
  const sentence = cut.lastIndexOf('. ');
  return (sentence > 140 ? cut.slice(0, sentence + 1) : cut.slice(0, cut.lastIndexOf(' ')) + '…');
}

export async function buildRecord(m, client, ctx) {
  const rec = { mediaType: m.media, tmdbId: m.id };

  if (m.media === 'movie') {
    const d = await client.movie(m.id);
    if (!d) return null;
    if (d.poster_path)   rec.poster   = d.poster_path;
    if (d.backdrop_path) rec.backdrop = d.backdrop_path;
    if (d.overview)      rec.overview = shortOverview(d.overview);
    if (d.runtime > 0)   rec.runtime  = d.runtime;
    return rec;
  }

  const show = await client.show(m.id);
  if (!show) return null;
  if (show.poster_path)   rec.poster   = show.poster_path;
  if (show.backdrop_path) rec.backdrop = show.backdrop_path;
  if (show.overview)      rec.overview = shortOverview(show.overview);

  const real = (show.seasons || []).map(s => s.season_number).filter(n => n > 0);
  const wanted = m.season != null ? [m.season] : real;
  const seasonData = await client.seasons(m.id, wanted);

  if (m.season != null) {
    rec.season = m.season;
    const sd = seasonData[m.season];
    if (sd && sd.poster_path) rec.poster   = sd.poster_path;
    if (sd && sd.overview)    rec.overview = shortOverview(sd.overview);
  }

  /* episode range for this item (chunks like "Eps 8–16" / "Finish") */
  const fallback = show.episode_run_time && show.episode_run_time[0] ? show.episode_run_time[0] : null;
  let eps = [];
  Object.entries(seasonData).forEach(([n, sd]) => (sd.episodes || []).forEach(e => eps.push({ season: +n, ...e })));
  if (m.season != null && m.range) eps = eps.filter(e => e.episode_number >= m.range[0] && e.episode_number <= m.range[1]);
  if (!eps.length) return rec;

  const known = eps.map(e => e.runtime).filter(r => r > 0).sort((a, b) => a - b);
  const typical = known.length ? known[Math.floor(known.length / 2)] : fallback;
  if (typical) {
    rec.runtime  = eps.reduce((sum, e) => sum + (e.runtime > 0 ? e.runtime : typical), 0);
    rec.episodes = eps.length;
  }
  return rec;
}

/* ════════════════════════════════════════════════════════
   MAIN
════════════════════════════════════════════════════════ */
async function main() {
  const args = process.argv.slice(2);
  const flag = n => args.includes(n);
  const only = args.includes('--only') ? (args[args.indexOf('--only') + 1] || '').split(',').filter(Boolean) : [];
  const htmlPath = args.includes('--html') ? path.resolve(args[args.indexOf('--html') + 1]) : DEFAULT_HTML;

  const key = process.env.TMDB_API_KEY;
  if (!key) {
    console.error('TMDB_API_KEY is not set.\n  export TMDB_API_KEY=your_key   (v3 API key or v4 read access token)');
    process.exit(1);
  }

  const html    = fs.readFileSync(htmlPath, 'utf8');
  const phases  = extractPhases(html);
  const items   = phases.flatMap(p => p.items.map(i => ({ ...i, phaseId: p.id })));
  const overrides = fs.existsSync(OVERRIDES) ? (JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')).overrides || {}) : {};
  const client  = makeClient({ key, refresh: flag('--refresh') });
  const todo    = only.length ? items.filter(i => only.includes(i.id)) : items;

  console.log(`Matching ${todo.length} of ${items.length} items…`);
  const results = [];
  let done = 0;
  const queue = todo.slice();
  async function worker() {
    while (queue.length) {
      const item = queue.shift();
      try { results.push(await matchItem(item, client, overrides)); }
      catch (e) { if (/rejected the API key/.test(e.message)) throw e; results.push({ item, status: 'unmatched', reason: 'Error: ' + e.message, parsed: parseTitle(item.title) }); }
      if (++done % 25 === 0) console.log(`  ${done}/${todo.length}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  const order = new Map(items.map((i, n) => [i.id, n]));
  results.sort((a, b) => order.get(a.item.id) - order.get(b.item.id));

  /* ── episode ranges: explicit "Eps a–b", and "Finish" = the rest of the season ── */
  const applied = results.filter(r => r.status === 'confident' || r.status === 'override');
  const bySeason = new Map();
  applied.forEach(r => { if (r.media === 'tv' && r.season != null) { const k = r.id + ':' + r.season; (bySeason.get(k) || bySeason.set(k, []).get(k)).push(r); } });
  const overlap = [];
  bySeason.forEach(group => {
    const explicit = group.filter(r => r.parsed.eps);
    const lastExplicit = explicit.length ? Math.max(...explicit.map(r => r.parsed.eps[1])) : 0;
    const chunked = group.some(r => r.parsed.eps || r.parsed.finish);
    group.forEach(r => {
      if (r.parsed.eps) r.range = r.parsed.eps;
      else if (r.parsed.finish) r.range = [lastExplicit + 1, 9999];
      else if (chunked) { r.range = null; r.noRuntime = true; overlap.push(r); }
    });
  });

  /* ── fetch details, build records ── */
  const data = {};
  const noPoster = [], noRuntime = [];
  for (const r of applied) {
    const rec = r.noRuntime ? await buildRecord({ ...r, season: r.season }, client) : await buildRecord(r, client);
    if (!rec) { r.status = 'unmatched'; r.reason = `TMDB id ${r.id} returned nothing`; continue; }
    if (r.noRuntime) { delete rec.runtime; delete rec.episodes; }
    if (!rec.poster) noPoster.push(r);
    if (!rec.runtime) noRuntime.push(r);
    data[r.item.id] = rec;
  }

  /* ── write index.html (only the generated block) ── */
  const keepOld = only.length ? readExisting(html) : {};
  const merged = { ...keepOld, ...data };
  const sorted = {};
  items.forEach(i => { if (merged[i.id]) sorted[i.id] = merged[i.id]; });
  const body = '{\n' + Object.entries(sorted).map(([id, rec]) => '  ' + JSON.stringify(id) + ': ' + JSON.stringify(rec).replace(/</g, '\\u003c')).join(',\n') + '\n}';

  if (!flag('--dry-run')) {
    const a = html.indexOf(BEGIN), b = html.indexOf(END);
    if (a < 0 || b < 0 || b < a) throw new Error(`Markers ${BEGIN} … ${END} not found in index.html`);
    fs.writeFileSync(htmlPath, html.slice(0, a + BEGIN.length) + body + html.slice(b));
  }

  /* ── report ── */
  fs.writeFileSync(REPORT_PATH, buildReport({ results, items, noPoster, noRuntime, overlap, dry: flag('--dry-run') }));

  const count = s => results.filter(r => r.status === s).length;
  console.log(`\nWritten:    ${Object.keys(data).length} items (${count('confident')} exact + ${count('override')} from overrides)`);
  console.log(`To review:  ${count('probable')} probable (NOT applied), ${count('unmatched')} unmatched, ${count('skipped')} marked none`);
  console.log(`Report:     ${path.relative(process.cwd(), REPORT_PATH)}`);
  console.log(`API calls:  ${client.requests()}${flag('--dry-run') ? '   (dry run: index.html untouched)' : ''}`);
}

function readExisting(html) {
  const a = html.indexOf(BEGIN), b = html.indexOf(END);
  if (a < 0 || b < 0) return {};
  try { return JSON.parse(html.slice(a + BEGIN.length, b)); } catch { return {}; }
}

/* ════════════════════════════════════════════════════════
   REPORT
════════════════════════════════════════════════════════ */
function buildReport({ results, noPoster, noRuntime, overlap, dry }) {
  const L = [];
  const c = s => results.filter(r => r.status === s);
  const link = (media, id) => `https://www.themoviedb.org/${media}/${id}`;
  const row = r => `${r.item.id} — **${r.item.title}** (${r.item.year}, ${r.item.type})`;
  const snippet = (r, s) => `"${r.item.id}": { "type": "${s.media}", "id": ${s.id}${r.parsed.season != null ? '' : ''} }`;

  L.push('# TMDB match report', '', `Generated ${new Date().toISOString()}${dry ? ' (dry run — index.html not changed)' : ''}`, '');
  L.push(`| Result | Count |`, `|---|---|`,
    `| Exact match, written to index.html | ${c('confident').length} |`,
    `| From tmdb-overrides.json | ${c('override').length} |`,
    `| **Probable — needs your OK (not written)** | ${c('probable').length} |`,
    `| **Unmatched / missing (not written)** | ${c('unmatched').length} |`,
    `| Marked "no TMDB entry" by you | ${c('skipped').length} |`, '');

  L.push('## How to approve a probable match', '',
    'Check the TMDB link. If it is the right title, copy its line into `tools/tmdb-overrides.json` under `"overrides"`, then re-run the script. If TMDB has nothing for a title, use `{ "none": true }` and it stops being listed.', '');

  L.push(`## Probable — please check (${c('probable').length})`, '');
  if (!c('probable').length) L.push('_None._', '');
  c('probable').forEach(r => {
    L.push(`### ${row(r)}`, `Why not applied: ${r.reason}`, '');
    r.candidates.forEach(s => L.push(`- ${describe(s)} — ${link(s.media, s.id)}`, `  \`${snippet(r, s)}\``));
    L.push('');
  });

  L.push(`## Unmatched / missing (${c('unmatched').length})`, '');
  if (!c('unmatched').length) L.push('_None._', '');
  c('unmatched').forEach(r => {
    L.push(`### ${row(r)}`, `Why: ${r.reason}`, '');
    (r.candidates || []).forEach(s => L.push(`- closest: ${describe(s)} — ${link(s.media, s.id)}`));
    (r.otherType || []).forEach(s => L.push(`- found as other type: ${describe(s)} — ${link(s.media, s.id)}  \`${snippet(r, s)}\``));
    if (!(r.candidates || []).length && !(r.otherType || []).length) L.push('- nothing returned');
    L.push('');
  });

  L.push(`## Written, but TMDB has no poster image (${noPoster.length})`, '');
  noPoster.forEach(r => L.push(`- ${row(r)} — ${link(r.media, r.id)}`));
  if (!noPoster.length) L.push('_None._');
  L.push('', `## Written, but no runtime data (${noRuntime.length})`, '', 'These titles are left out of the "hours" stats and counted separately.', '');
  noRuntime.forEach(r => L.push(`- ${row(r)}`));
  if (!noRuntime.length) L.push('_None._');
  L.push('', `## Whole-season entries that overlap chunked entries (${overlap.length})`, '',
    'These share a season with "Eps a–b" / "Finish" entries, so their runtime is deliberately left out to avoid counting the season twice.', '');
  overlap.forEach(r => L.push(`- ${row(r)}`));
  if (!overlap.length) L.push('_None._');
  L.push('', `## Marked "no TMDB entry" (${c('skipped').length})`, '');
  c('skipped').forEach(r => L.push(`- ${row(r)}`));
  if (!c('skipped').length) L.push('_None._');
  L.push('', '## Exact matches written', '');
  [...c('confident'), ...c('override')].forEach(r => L.push(`- ${row(r)} → ${r.matched || `${r.media} ${r.id}`} ${link(r.media, r.id)}`));
  L.push('');
  return L.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('\n' + e.message); process.exit(1); });
}
