#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   fetch-hotstar.mjs — LOCAL SCRIPT (not loaded by the site)

   Finds the real JioHotstar page for each title that is on JioHotstar
   in India (per the where-to-watch data from fetch-watch.mjs), so the
   "JioHotstar" button can open that title directly instead of the
   home page.

   Source: JioHotstar's own public sitemaps (the ones listed in
   https://www.hotstar.com/robots.txt). No account, no API key, and it
   never touches the disallowed /search paths. Pages are plain
   /in/movies/<name>/<id> and /in/shows/<name>/<id> URLs; for movies
   that have one, the "/watch" page is used.

   Matching is conservative: the title's URL name must EXACTLY equal the
   slug of the item title (optionally with the release year). Anything
   ambiguous or not found is left out and listed in
   tools/hotstar-report.md. Nothing is guessed. The result is written
   between "BEGIN HOTSTAR DATA" and "END HOTSTAR DATA" in index.html.

     node tools/fetch-hotstar.mjs [--dry-run] [--html path]

   Re-run whenever you re-run fetch-watch.mjs. Responses are cached in
   tools/.cache (git-ignored); use --refresh to re-download.
════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractPhases } from './fetch-tmdb.mjs';

const HERE      = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = process.env.TMDB_CACHE_DIR || path.join(HERE, '.cache');
const REPORT    = process.env.HOTSTAR_REPORT || path.join(HERE, 'hotstar-report.md');
const BASE      = (process.env.HOTSTAR_BASE || 'https://www.hotstar.com').replace(/\/$/, '');
const JIOHOTSTAR_PROVIDER_ID = 2336;
const BEGIN = '/* BEGIN HOTSTAR DATA */', END = '/* END HOTSTAR DATA */';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ── pure helpers ── */
export const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/* "Agents of S.H.I.E.L.D. — Season 5 (Eps 1–19)" → "Agents of S.H.I.E.L.D." etc. */
export function baseTitle(title) {
  return String(title).replace(/\s+—\s+Season\s+\d+.*$/i, '').replace(/\s*\((Eps?|Finish)[^)]*\)\s*$/i, '')
    .replace(/^(Special Presentation|Special):\s*/i, '').replace(/\s*\((Netflix|Raimi|Ang Lee|Webb|Marc Webb|Sam Raimi)\)\s*$/i, '').trim();
}
const firstYear = y => (String(y).match(/\d{4}/) || [])[0];

/* URL names to look for, in two tiers.
   safe  = the title's own slug, with the release year or with "marvel-s-" in front ("marvel-s-daredevil").
   loose = the title with something removed (a leading "Marvel's", an unexplained "(…)"), which could
           land on a different title; these are listed for you to check and NOT written. */
export function candidateSlugs(item) {
  const b = baseTitle(item.title), y = firstYear(item.year);
  const own = slugify(b);
  const safe = [], loose = [];
  const withYear = s => (y ? [`${s}-${y}`, s] : [s]);
  if (own) {
    safe.push(...withYear(own));
    if (!/^marvel-/.test(own)) safe.push(...withYear(`marvel-s-${own}`));
    const stripped = own.replace(/^marvel-(s-)?/, '');
    if (stripped !== own && stripped) loose.push(...withYear(stripped));
  }
  const noParen = slugify(b.replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  if (noParen && noParen !== own) loose.push(...withYear(noParen));
  const inSafe = new Set(safe);
  return { safe, loose: [...new Set(loose)].filter(s => !inSafe.has(s)) };
}

/* index: Map slug → [{ path, id }] */
export function indexUrls(urls, kind) {
  const m = new Map();
  for (const u of urls) {
    const mm = u.match(new RegExp(`/in/${kind}/([^/]+)/(\\d+)(/watch)?$`));
    if (!mm) continue;
    const entry = { path: `/in/${kind}/${mm[1]}/${mm[2]}`, id: mm[2] };
    if (!m.has(mm[1])) m.set(mm[1], new Map());
    m.get(mm[1]).set(entry.id, entry);
  }
  return new Map([...m].map(([s, byId]) => [s, [...byId.values()]]));
}

/* → { status: 'match' | 'probable', path, slug } | { status: 'ambiguous', slug, hits } | { status: 'none' } */
export function matchItem(item, index, overrides = {}) {
  const kind = item.type === 'film' || item.type === 'short' ? 'movies' : 'shows';
  const idx = index[kind];
  if (overrides[item.id]) {
    const ov = overrides[item.id];
    if (ov.none) return { status: 'skipped', kind };
    return { status: 'match', path: ov.path, kind, slug: 'override', override: true };
  }
  const { safe, loose } = candidateSlugs(item);
  for (const [tier, status] of [[safe, 'match'], [loose, 'probable']]) {
    for (const slug of tier) {
      const hits = idx.get(slug);
      if (!hits) continue;
      if (hits.length === 1) return { status, path: hits[0].path, kind, slug };
      return { status: 'ambiguous', slug, kind, hits: hits.map(h => h.path) };
    }
  }
  return { status: 'none', kind };
}

/* ── network (sitemaps only) ── */
async function getText(url, { refresh }) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cache = path.join(CACHE_DIR, 'hotstar_' + url.replace(/[^a-z0-9]+/gi, '_').slice(-150) + '.txt');
  if (!refresh && fs.existsSync(cache)) return fs.readFileSync(cache, 'utf8');
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; personal-checklist-sitemap-reader)', accept: 'application/xml,text/xml' } });
      if (res.ok) { const t = await res.text(); fs.writeFileSync(cache, t); return t; }
      if (res.status === 404) throw new Error('404 ' + url);
    } catch (e) { if (attempt === 3 || /^404/.test(e.message)) throw e; }
    await sleep(800 * 2 ** attempt);
  }
}
const locs = xml => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1]);

export function renderBlock(data) {
  const rows = Object.keys(data.links).sort().map(k => `    ${JSON.stringify(k)}: ${JSON.stringify(data.links[k])}`).join(',\n');
  return `{\n  "fetched": ${JSON.stringify(data.fetched)},\n  "links": {\n${rows}\n  }\n}`;
}
export function writeBlock(html, data) {
  const a = html.indexOf(BEGIN), b = html.indexOf(END);
  if (a < 0 || b < a) throw new Error('Could not find the HOTSTAR DATA markers in index.html');
  return html.slice(0, a + BEGIN.length) + renderBlock(data) + html.slice(b);
}

/* which items are on JioHotstar in India, according to the where-to-watch data */
export function jiohotstarItems(html, items) {
  const grab = (b, e) => { const a = html.indexOf(b), z = html.indexOf(e); return JSON.parse(html.slice(a + b.length, z)); };
  const tmdb = grab('/* BEGIN TMDB DATA */', '/* END TMDB DATA */');
  const watch = grab('/* BEGIN WATCH DATA */', '/* END WATCH DATA */');
  if (!watch.titles) throw new Error('No WATCH DATA yet — run tools/fetch-watch.mjs first');
  return items.filter(i => {
    const t = tmdb[i.id]; if (!t) return false;
    const w = watch.titles[`${t.mediaType}:${t.tmdbId}`]; const r = w && w.IN;
    return !!(r && Object.values(r).some(ids => ids.includes(JIOHOTSTAR_PROVIDER_ID)));
  });
}

async function main() {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run'), refresh = args.includes('--refresh');
  const file = path.resolve(args.includes('--html') ? args[args.indexOf('--html') + 1] : path.join(HERE, '..', 'index.html'));
  const html = fs.readFileSync(file, 'utf8');
  const items = extractPhases(html).flatMap(p => p.items);
  const onJH = jiohotstarItems(html, items);
  console.log(`${onJH.length} of ${items.length} titles are on JioHotstar in India (per the watch data).`);

  const root = await getText(`${BASE}/in/new-sitemap.xml`, { refresh });
  const parts = locs(root).map(u => u.replace(/^https?:\/\/[^/]+/, BASE));
  const want = kind => parts.filter(u => new RegExp(`/new-sitemap-${kind}-\\d+\\.xml$`).test(u));
  const fetchAll = async kind => (await Promise.all(want(kind).map(u => getText(u, { refresh })))).flatMap(locs);
  const [movieUrls, showUrls, watchUrls] = [await fetchAll('MOVIE'), await fetchAll('SHOWS'), await fetchAll('MOVIE_WATCH_PAGES')];
  console.log(`Sitemaps: ${movieUrls.length} movie pages, ${showUrls.length} show pages, ${watchUrls.length} movie watch pages.`);
  const watchSet = new Set(watchUrls.map(u => u.replace(/^https?:\/\/[^/]+/, '')));
  const index = { movies: indexUrls(movieUrls, 'movies'), shows: indexUrls(showUrls, 'shows') };

  const OVERRIDES = process.env.HOTSTAR_OVERRIDES || path.join(HERE, 'hotstar-overrides.json');
  const overrides = fs.existsSync(OVERRIDES) ? (JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')).overrides || {}) : {};
  const links = {}, rows = { match: [], probable: [], ambiguous: [], none: [], skipped: [] };
  for (const item of onJH) {
    const r = matchItem(item, index, overrides);
    if (r.status === 'match') {
      links[item.id] = r.kind === 'movies' && (r.override || watchSet.has(r.path + '/watch')) && !/\/watch$/.test(r.path) ? r.path + '/watch' : r.path;
      rows.match.push([item, links[item.id]]);
    } else rows[r.status].push([item, r]);
  }
  console.log(`\nMatched (exact): ${rows.match.length}\nProbable (not written, please check): ${rows.probable.length}\nAmbiguous: ${rows.ambiguous.length} (left out)\nNot found: ${rows.none.length} (left out; the button opens the JioHotstar home page)`);

  const L = ['# JioHotstar link report', '', `Generated ${new Date().toISOString()}${dry ? ' (dry run)' : ''}`, '',
    `Matched ${rows.match.length} · probable ${rows.probable.length} · ambiguous ${rows.ambiguous.length} · not found ${rows.none.length}. Only EXACT name matches are written; please spot-check them.`, '',
    `## Matched (${rows.match.length})`, '', ...rows.match.map(([i, p]) => `- ${i.id} — ${i.title} (${i.year}) → ${BASE}${p}`), '',
    `## Probable — NOT written, please check (${rows.probable.length})`, '', 'If a link is right, copy its line into `tools/hotstar-overrides.json` under `"overrides"` and re-run. If JioHotstar has no page for a title use `{ "none": true }`.', '', ...rows.probable.map(([i, r]) => `- ${i.id} — ${i.title} (${i.year}) → ${BASE}${r.path}\n  \`"${i.id}": { "path": "${r.path}" }\``), '',
    `## Ambiguous — left out (${rows.ambiguous.length})`, '', ...rows.ambiguous.map(([i, r]) => `- ${i.id} — ${i.title}: "${r.slug}" matches several pages: ${r.hits.join(', ')}`), '',
    `## Not found — left out (${rows.none.length})`, '', ...rows.none.map(([i]) => `- ${i.id} — ${i.title} (${i.year})`), ''];
  fs.writeFileSync(REPORT, L.join('\n'));
  console.log('Report:    ' + path.relative(process.cwd(), REPORT));
  if (dry) { console.log('(dry run: index.html untouched)'); return; }
  fs.writeFileSync(file, writeBlock(html, { fetched: new Date().toISOString().slice(0, 10), links }));
  console.log('Written to ' + path.relative(process.cwd(), file));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('\nFAILED: ' + e.message); process.exit(1); });
}
