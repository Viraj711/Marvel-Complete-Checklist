#!/usr/bin/env node
/* ════════════════════════════════════════════════════════
   e2e.mjs — browser checks + screenshots (Playwright + Chromium)

   Serves the repo locally, seeds OLD-format saved progress, and checks
   behaviour, accessibility and layout at 375 / 768 / 1440 px.

   Usage:
     node tools/e2e.mjs                 # real index.html (no poster data → fallback cards)
     node tools/e2e.mjs --mock-posters  # injects MOCK poster data + fake images (for layout checks only)
     node tools/e2e.mjs --images-only   # only the poster-image tests (lazy, CLS, fallback) — lighter on memory

   Env:  E2E_OUT=<dir> for screenshots (default: ./tools/.e2e-out, git-ignored)
         NODE_PATH should include a Playwright install; axe-core is used if it can be resolved.
════════════════════════════════════════════════════════ */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { extractPhases } from './fetch-tmdb.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let axeSource = null;
try { axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch {}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT  = process.env.E2E_OUT || path.join(ROOT, 'tools', '.e2e-out');
const IMAGES_ONLY = process.argv.includes('--images-only');   // just the poster-image tests (mock TMDB data)
const MOCK = process.argv.includes('--mock-posters') || IMAGES_ONLY;
fs.mkdirSync(OUT, { recursive: true });

const phases = extractPhases(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
const ITEMS  = JSON.parse(JSON.stringify(phases.flatMap(p => p.items)));

/* ── old-format progress, exactly what the previous version wrote (plus one stale id) ── */
const OLD_PROGRESS = { c1: true, c2: true, 'p1-1': true, 'p1-9': true, 'p3b-7': true, 'p1-4': false, 'long-gone-id': true };
const EXPECT_WATCHED = 5;

/* ── mock TMDB data + fake images ── */
const hue = id => [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
function mockData() {
  const out = {};
  ITEMS.forEach(i => {
    out[i.id] = {
      mediaType: i.type === 'film' || i.type === 'short' ? 'movie' : 'tv', tmdbId: 1,
      poster: `/mock-${i.id}.svg`, backdrop: '/mock-backdrop.svg',
      overview: 'Mock synopsis for layout testing only. A short paragraph that wraps over a few lines so the detail panel can be checked at every size, without using any real artwork.',
      ...(i.type === 'film' ? { runtime: 100 + (hue(i.id) % 60) } : i.type === 'short' ? { runtime: 12 } : { runtime: 8 * 45, episodes: 8 }),
    };
  });
  return out;
}
const mockWatch = () => {
  const titles = {};
  ITEMS.forEach((i, n) => {
    const k = (i.type === 'film' || i.type === 'short' ? 'movie' : 'tv') + ':1';
    titles[k] = { imdb: 'tt0000001', IN: { s: [8], r: [192] }, US: { s: [337, 8], b: [10, 9999] }, GB: { a: [9999] } };
  });
  return { fetched: '2026-01-01', regions: ['IN', 'US', 'GB', 'CA', 'AU'], providers: { 8: { n: 'Netflix', l: null }, 10: { n: 'Amazon Video', l: null }, 192: { n: 'YouTube', l: null }, 337: { n: 'Disney Plus', l: null }, 9999: { n: 'Mystery Service', l: null } }, titles };
};
const posterSvg = (id, w, h) => {
  const hh = hue(id);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hh},60%,38%)"/><stop offset="1" stop-color="hsl(${(hh + 60) % 360},50%,12%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="52%" fill="#fff" font-size="${w / 7}" text-anchor="middle" font-family="sans-serif" opacity=".85">MOCK</text></svg>`;
};

/* ── static server ── */
const MIME = { '.html': 'text/html', '.woff2': 'font/woff2', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let f = path.join(ROOT, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(f);
  if (MOCK && f.endsWith('index.html')) body = Buffer.from(body.toString().replace(/\/\* BEGIN TMDB DATA \*\/[\s\S]*?\/\* END TMDB DATA \*\//, () => '/* BEGIN TMDB DATA */' + JSON.stringify(mockData()) + '/* END TMDB DATA */'));   // swap whatever data is there for MOCK data
  if (MOCK && f.endsWith('index.html')) body = Buffer.from(body.toString().replace(/\/\* BEGIN WATCH DATA \*\/[\s\S]*?\/\* END WATCH DATA \*\//, () => '/* BEGIN WATCH DATA */' + JSON.stringify(mockWatch()) + '/* END WATCH DATA */'));
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(body);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

/* ── helpers ── */
let failures = 0, passes = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); passes++; results.push(['ok', name]); console.log('  ok   ' + name); }
  catch (e) { failures++; results.push(['FAIL', name]); console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').slice(0, 14).map(l => l.slice(0, 400)).join('\n       ')); }
}

let browser = await chromium.launch();

async function newPage(vp, { seed = true, splashSeen = true, reducedMotion = 'no-preference', clock } = {}) {
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: 1, reducedMotion, hasTouch: vp.w < 800, acceptDownloads: true });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', m => { if (m.type() === 'error') problems.push('console.error: ' + m.text()); });
  page.on('pageerror', e => problems.push('pageerror: ' + e.message));
  page.on('requestfailed', r => problems.push('requestfailed: ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`); });
  if (MOCK) {
    await page.route('https://image.tmdb.org/**', route => {
      const u = route.request().url();
      const m = u.match(/mock-(.+)\.svg/);
      const big = /w780|w1280/.test(u);
      const bd  = /backdrop/.test(u);
      route.fulfill({ status: 200, contentType: 'image/svg+xml', body: posterSvg(m ? m[1] : 'bd', bd ? 1280 : big ? 780 : 342, bd ? 720 : big ? 1170 : 513) });
    });
  }
  await page.addInitScript(({ seed, old, splashSeen }) => {
    if (seed && !localStorage.getItem('__seeded')) { localStorage.setItem('marvel-watchlist-v3', JSON.stringify(old)); localStorage.setItem('__seeded', '1'); }
    if (splashSeen) sessionStorage.setItem('marvel-splash-seen', '1');
  }, { seed, old: OLD_PROGRESS, splashSeen });
  if (clock) await page.clock.install({ time: new Date(clock) });
  return { ctx, page, problems };
}
const goto = async (page, hash = '') => { await page.goto(BASE + hash); await page.waitForSelector('#app:not([inert])'); };
const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(OUT, name + '.png'), ...opts });
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('marvel-watchlist-v3')));

const VIEWPORTS = [{ n: '375', w: 375, h: 812 }, { n: '768', w: 768, h: 1024 }, { n: '1440', w: 1440, h: 900 }];

/* ════════════════════════════════════════════════════════
   1. OLD SAVED PROGRESS STILL LOADS
════════════════════════════════════════════════════════ */
if (!IMAGES_ONLY) {
console.log('\nOld saved progress');
{
  const { ctx, page, problems } = await newPage(VIEWPORTS[2]);
  await goto(page);
  await t('old-format progress ({id:true}) is read; stale ids are ignored', async () => {
    assert.equal(await page.textContent('#h-watched'), String(EXPECT_WATCHED));
    assert.equal(await page.textContent('#nav-pct'), '3%');
    assert.equal(await page.textContent('#h-total'), String(ITEMS.length));
  });
  await t('progress was NOT rewritten or migrated on load', async () => {
    assert.deepEqual(await stored(page), OLD_PROGRESS);
  });
  await page.click('.nav-tab[data-page="watchlist"]');
  await t('exactly the previously-watched items show as watched', async () => {
    const ids = await page.$$eval('.card.is-watched', els => els.map(e => e.dataset.item).sort());
    assert.deepEqual(ids, ['c1', 'c2', 'p1-1', 'p1-9', 'p3b-7'].sort());
  });
  await t('toggling keeps the same key and {id:boolean} shape, and keeps other entries', async () => {
    await page.click('[data-toggle="p1-2"]');
    const s = await stored(page);
    assert.equal(s['p1-2'], true);
    assert.equal(s['c1'], true);
    assert.equal(s['long-gone-id'], true);
    assert.deepEqual(Object.keys(s).filter(k => k.startsWith('marvel')), []);
  });
  await t('only the two legacy-compatible localStorage keys exist (progress + ui prefs)', async () => {
    const keys = (await page.evaluate(() => Object.keys(localStorage))).filter(k => k !== '__seeded').sort();
    assert.ok(keys.every(k => ['marvel-watchlist-v3', 'marvel-ui-prefs-v1'].includes(k)), keys.join(','));
  });
  await ctx.close();

  const c2 = await newPage(VIEWPORTS[0], { seed: false });
  await c2.page.addInitScript(() => { if (!localStorage.getItem('__c')) { localStorage.setItem('marvel-watchlist-v3', '{not json'); localStorage.setItem('__c', '1'); } });
  await goto(c2.page);
  await t('corrupt saved data does not break the app (starts at 0)', async () => {
    assert.equal(await c2.page.textContent('#h-watched'), '0');
    assert.deepEqual(c2.problems, []);
  });
  await c2.ctx.close();
}

/* ════════════════════════════════════════════════════════
   2. PER-VIEWPORT: ERRORS, OVERFLOW, SCREENSHOTS, TAP TARGETS
════════════════════════════════════════════════════════ */
for (const vp of VIEWPORTS) {
  console.log(`\nViewport ${vp.n}px`);
  const { ctx, page, problems } = await newPage(vp);
  await goto(page);
  await page.waitForTimeout(500);
  await shot(page, `${vp.n}-1-home`);
  await shot(page, `${vp.n}-1b-home-full`, { fullPage: true });

  const noOverflow = async name => t(`no horizontal overflow: ${name}`, async () => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(o.sw <= o.iw, `scrollWidth ${o.sw} > ${o.iw}`);
  });
  await noOverflow('home');

  await page.click('.nav-tab[data-page="watchlist"]');
  await page.waitForTimeout(300);
  await shot(page, `${vp.n}-2-watchlist`);
  await noOverflow('watchlist');
  await t('grid columns: 2 on mobile, 5-6 on desktop', async () => {
    const cols = await page.$eval('.grid', g => getComputedStyle(g).gridTemplateColumns.split(' ').length);
    const want = vp.w < 600 ? [2] : vp.w < 1100 ? [3, 4] : [5, 6];
    assert.ok(want.includes(cols), `${cols} columns at ${vp.w}px`);
  });
  await t(`every one of the ${ITEMS.length} items is rendered exactly once`, async () => {
    const ids = await page.$$eval('.card', els => els.map(e => e.dataset.item));
    assert.equal(ids.length, ITEMS.length);
    assert.deepEqual([...ids].sort(), ITEMS.map(i => i.id).sort());
  });
  await t('order numbers are stable 1..N in list order', async () => {
    const nums = await page.$$eval('.card .chip-order', els => els.map(e => +e.textContent));
    assert.deepEqual(nums, Array.from({ length: ITEMS.length }, (_, i) => i + 1));
  });
  await t('poster boxes are 2:3 and fixed (no layout shift from images)', async () => {
    const r = await page.$$eval('.card .poster', els => els.slice(0, 12).map(e => { const b = e.getBoundingClientRect(); return b.height / b.width; }));
    r.forEach(x => assert.ok(Math.abs(x - 1.5) < 0.02, 'ratio ' + x));
  });

  // scroll + more screenshots
  await page.evaluate(() => window.scrollTo(0, 1400));
  await page.waitForTimeout(400);
  await shot(page, `${vp.n}-3-watchlist-scrolled`);

  // list view
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('.seg [data-view="list"]');
  await page.waitForTimeout(250);
  await shot(page, `${vp.n}-4-list`);
  await noOverflow('list view');
  await page.click('.seg [data-view="grid"]');

  // mobile filters disclosure
  if (vp.w < 760) {
    await page.click('#fb-toggle');
    await page.waitForTimeout(150);
    await shot(page, `${vp.n}-5-filters-open`);
    await page.click('#fb-toggle');
  }

  // detail panel
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('.card[data-item="p1-1"] .card-art');
  await page.waitForSelector('#detail[open]');
  await page.waitForTimeout(450);
  await shot(page, `${vp.n}-6-detail`);
  await t('detail panel shows title, kicker and watched toggle', async () => {
    assert.equal(await page.textContent('#detail-title'), 'Iron Man');
    assert.ok(await page.isVisible('#detail [data-toggle]'));
  });
  await t('detail panel fits the viewport (scrolls inside, no overflow)', async () => {
    const b = await page.$eval('#detail-sheet', e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; });
    assert.ok(b.top >= 0 && b.bottom <= b.h + 1, JSON.stringify(b));
  });
  await page.keyboard.press('Escape');
  await t('Escape closes the panel and returns focus to the poster that opened it', async () => {
    assert.ok(!(await page.isVisible('#detail')));
    assert.equal(await page.evaluate(() => document.activeElement.closest('.card')?.dataset.item), 'p1-1');
  });

  // stats
  await page.click('.nav-tab[data-page="stats"]');
  await page.waitForTimeout(500);
  await shot(page, `${vp.n}-7-stats`);
  await shot(page, `${vp.n}-7b-stats-full`, { fullPage: true });
  await noOverflow('stats');

  // share image
  await page.click('[data-action="share"]');
  await page.waitForSelector('#share-dialog[open]');
  await page.waitForTimeout(400);
  await shot(page, `${vp.n}-8-share`);
  await t('share image is drawn (not blank) and contains no poster art (no image drawn from network)', async () => {
    const stats = await page.$eval('#share-canvas', c => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0; for (let i = 0; i < d.length; i += 4 * 97) if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) lit++;
      return { lit, w: c.width, h: c.height };
    });
    assert.ok(stats.lit > 500, 'canvas looks blank: ' + JSON.stringify(stats));
  });
  if (vp.w === 1440) {
    await t('"Download PNG" produces a PNG file', async () => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="share-download"]')]);
      assert.equal(dl.suggestedFilename(), 'marvel-progress.png');
      const p = await dl.path();
      assert.deepEqual([...fs.readFileSync(p).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
      fs.copyFileSync(p, path.join(OUT, 'share-image-sample.png'));
    });
  }
  await page.keyboard.press('Escape');

  // tap targets
  await page.click('.nav-tab[data-page="watchlist"]');
  await page.waitForTimeout(200);
  await t('interactive controls are ≥ 44px tall (nav, filters, toggles, phase buttons)', async () => {
    const small = await page.evaluate(() => {
      const sel = 'button, select, input, a[href]';
      const bad = [];
      document.querySelectorAll(sel).forEach(el => {
        if (el.closest('.sbadge') || el.classList.contains('sbadge') || el.classList.contains('skip-link')) return; // badges carry a 44px ::after hit area
        const cs = getComputedStyle(el), r = el.getBoundingClientRect();
        if (!r.width || !r.height || cs.visibility === 'hidden' || el.closest('[hidden]') || el.closest('dialog:not([open])') || el.closest('.page:not(.active)')) return;
        if (r.height < 43.5 || r.width < 43.5) bad.push(`${el.tagName.toLowerCase()}.${(el.className + '').split(' ')[0]} ${Math.round(r.width)}x${Math.round(r.height)}`);
      });
      return [...new Set(bad)];
    });
    assert.deepEqual(small, []);
  });

  await t('no console errors, page errors or failed requests', async () => assert.deepEqual(problems, []));
  await ctx.close();
}

/* ════════════════════════════════════════════════════════
   3. BEHAVIOUR (desktop)
════════════════════════════════════════════════════════ */
console.log('\nBehaviour');
{
  const { ctx, page, problems } = await newPage(VIEWPORTS[2]);
  await goto(page);

  await t('hero "Mark watched" marks the Up Next title, advances, and Undo restores it', async () => {
    const first = await page.getAttribute('[data-mark-next]', 'data-mark-next');
    assert.equal(first, 'c3');                            // c1,c2 are watched → c3 is the first unwatched, as before
    await page.click('[data-mark-next]');
    assert.equal((await stored(page)).c3, true);
    assert.notEqual(await page.getAttribute('[data-mark-next]', 'data-mark-next'), 'c3');
    await page.click('#toast-action');
    assert.equal((await stored(page)).c3, false);
    assert.equal(await page.getAttribute('[data-mark-next]', 'data-mark-next'), 'c3');
  });
  await t('"Coming up" shows the next 5 (hero + 5 = the original 6 up-next cards)', async () => {
    assert.equal(await page.$$eval('#next-cards .queue-card', e => e.length), 5);
  });
  await t('ring + counts follow progress', async () => {
    assert.equal(await page.textContent('#big-ring-num'), '3%');
  });

  await page.click('.nav-tab[data-page="watchlist"]');

  await t('type filter: Films → 84 cards', async () => { await page.selectOption('#f-type', 'film'); assert.equal(await page.$$eval('.card', e => e.length), 84); });
  await t('status filter: Films + Watched → only watched films', async () => {
    await page.selectOption('#f-status', 'watched');
    const ids = await page.$$eval('.card', e => e.map(x => x.dataset.item).sort());
    assert.deepEqual(ids, ['p1-1', 'p1-9', 'p3b-7']);
  });
  await t('"Clear filters" restores all items', async () => { await page.click('#clear-filters'); assert.equal(await page.$$eval('.card', e => e.length), ITEMS.length); });
  await t('universe filter: MCU → 111, Sony → 14, Fox → 17, Animated → 38, Pre-MCU → 13 (193 in total)', async () => {
    const want = { mcu: 111, sony: 14, fox: 17, animated: 38, legacy: 13 };
    try {
      for (const [u, n] of Object.entries(want)) { await page.selectOption('#f-universe', u); assert.equal(await page.$$eval('.card', e => e.length), n, u); }
    } finally { await page.click('#clear-filters'); }   // never leave a filter on for the tests that follow
  });
  await t('search matches title, year and note (as before)', async () => {
    await page.fill('#search', 'iron man'); await page.waitForTimeout(300);
    const titles = await page.$$eval('.card .card-title', e => e.map(x => x.textContent));
    assert.ok(titles.includes('Iron Man') && titles.includes('Iron Man 2'));
    await page.fill('#search', '1966'); await page.waitForTimeout(300);
    assert.deepEqual(await page.$$eval('.card .card-title', e => e.map(x => x.textContent)), ['The Marvel Super Heroes']);
    await page.fill('#search', 'upside-down'); await page.waitForTimeout(300);
    assert.deepEqual(await page.$$eval('.card .card-title', e => e.map(x => x.textContent)), ['Spider-Man (Raimi)']);
    await page.fill('#search', 'zzzz-nothing'); await page.waitForTimeout(300);
    assert.ok(await page.isVisible('.empty'));
    await page.fill('#search', ''); await page.waitForTimeout(300);
    assert.equal(await page.$$eval('.card', e => e.length), ITEMS.length);
  });

  await t('phase header shows "x / y"; Mark phase watched + Undo', async () => {
    const hdr = '#phase-legacy-ff';
    assert.equal((await page.textContent(`${hdr} .pt-count`)).trim(), '0 / 4');
    await page.click(`${hdr} .phase-mark`);
    assert.equal((await page.textContent(`${hdr} .pt-count`)).trim(), '4 / 4');
    assert.ok(await page.$eval(hdr, e => e.classList.contains('is-complete')));
    const s = await stored(page); ['ff1', 'ff2', 'ff3', 'ff4'].forEach(id => assert.equal(s[id], true));
    await page.click('#toast-action');
    assert.equal((await page.textContent(`${hdr} .pt-count`)).trim(), '0 / 4');
    const s2 = await stored(page); ['ff1', 'ff2', 'ff3', 'ff4'].forEach(id => assert.ok(!s2[id]));
  });
  await t('sections collapse/expand (aria-expanded) and remember it after reload', async () => {
    await page.click('[data-phase-toggle="legacy-ff"]');
    assert.equal(await page.getAttribute('[data-phase-toggle="legacy-ff"]', 'aria-expanded'), 'false');
    assert.ok(!(await page.isVisible('#body-legacy-ff')));
    await page.reload(); await page.waitForSelector('#app:not([inert])');
    await page.click('.nav-tab[data-page="watchlist"]');
    assert.equal(await page.getAttribute('[data-phase-toggle="legacy-ff"]', 'aria-expanded'), 'false');
    await page.click('[data-phase-toggle="legacy-ff"]');
  });
  await t('list/grid choice is remembered after reload', async () => {
    await page.click('.seg [data-view="list"]');
    await page.reload(); await page.waitForSelector('#app:not([inert])');
    await page.click('.nav-tab[data-page="watchlist"]');
    assert.ok(await page.$eval('.grid', g => g.classList.contains('is-list')));
    await page.click('.seg [data-view="grid"]');
  });
  await t('Reset asks first, then clears everything', async () => {
    let msg = ''; page.once('dialog', d => { msg = d.message(); d.dismiss(); });
    await page.click('#reset-btn');
    assert.match(msg, /Clear ALL watch progress/);
    assert.ok(Object.values(await stored(page)).some(Boolean));
    page.once('dialog', d => d.accept());
    await page.click('#reset-btn');
    assert.equal(await page.textContent('#nav-pct'), '0%');
    assert.ok(!Object.values(await stored(page)).some(Boolean));
  });
  await t('hash routing: #stats opens Stats, back button works', async () => {
    await page.click('.nav-tab[data-page="stats"]');
    assert.ok(page.url().endsWith('#stats'));
    await page.goBack();
    await page.waitForTimeout(200);
    assert.equal(await page.getAttribute('.nav-tab[aria-current="page"]', 'data-page'), 'watchlist');
  });
  await t('no console errors during behaviour tests', async () => assert.deepEqual(problems, []));
  await ctx.close();
}

/* ════════════════════════════════════════════════════════
   3b. WHERE TO WATCH + IMDb
════════════════════════════════════════════════════════ */
console.log('\nWhere to watch & IMDb');
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tm = JSON.parse(html.match(/BEGIN TMDB DATA \*\/(\{[\s\S]*?\})\/\* END TMDB/)[1]);
  const wm = JSON.parse(html.match(/BEGIN WATCH DATA \*\/(\{[\s\S]*?\})\/\* END WATCH/)[1]);
  const haveWatch = !!wm.titles;
  const { ctx, page, problems } = await newPage(VIEWPORTS[2]);
  await goto(page, '#watchlist');

  if (!MOCK && haveWatch) {
    await t('data: every titled item resolves to watch data; nearly all have an IMDb id', async () => {
      const ids = Object.keys(tm), have = ids.filter(id => wm.titles[`${tm[id].mediaType}:${tm[id].tmdbId}`]);
      assert.equal(have.length, ids.length, 'items without watch data');
      const imdb = ids.filter(id => (wm.titles[`${tm[id].mediaType}:${tm[id].tmdbId}`] || {}).imdb);
      assert.ok(imdb.length >= ids.length - 6, `only ${imdb.length}/${ids.length} have IMDb ids`);
    });
  }
  await t('detail panel: "Where to watch" with a region picker (5 regions)', async () => {
    await page.click('.card[data-item="p1-1"] .card-art');
    await page.waitForSelector('#detail[open]');
    if (!MOCK && !haveWatch) return;
    assert.equal(await page.$$eval('#region-select option', e => e.length), 5);
    assert.ok((await page.textContent('#watch-list')).trim().length > 0);
  });
  await t('IMDb link: opens the title on imdb.com (or an IMDb title search when TMDB has no id)', async () => {
    const href = await page.getAttribute('.imdb-btn', 'href');
    assert.match(href, /^https:\/\/www\.imdb\.com\/(title\/tt\d+\/|find\/\?q=.+&s=tt)/);
    if (MOCK || haveWatch) assert.match(href, /\/title\/tt\d+\//);
    assert.equal(await page.getAttribute('.imdb-btn', 'target'), '_blank');
    assert.match(await page.getAttribute('.imdb-btn', 'rel'), /noopener/);
  });
  if (MOCK) {
    await t('changing region updates the detail list and the card chips, and is remembered', async () => {
      await page.selectOption('#region-select', 'US');
      assert.match(await page.textContent('#watch-list'), /Disney Plus/);
      await page.selectOption('#region-select', 'IN');
      assert.match(await page.textContent('#watch-list'), /Netflix/);
      await page.selectOption('#region-select', 'US');
      await page.keyboard.press('Escape');
      assert.match(await page.textContent('.card[data-item="p1-1"] .card-streams'), /Disney\+/);   // "Disney Plus" is shortened
      await page.reload(); await page.waitForSelector('#app:not([inert])');
      assert.match(await page.textContent('.card[data-item="p1-1"] .card-streams'), /Disney\+/);
    });
  }
  await t('where-to-watch buttons go STRAIGHT to the service: never via TMDB or JustWatch', async () => {
    await page.waitForSelector('.card');
    const hrefs = await page.$$eval('.card a.sbadge', e => e.map(a => a.href));
    if (MOCK || haveWatch) { assert.ok(hrefs.length > 20, 'few chips'); hrefs.forEach(h => assert.match(h, /^https:\/\//)); }
    const all = await page.$$eval('.card a.sbadge, #detail a.prov, #detail a.sbadge', e => e.map(a => a.href));
    all.forEach(h => assert.doesNotMatch(h, /themoviedb\.org|justwatch\.com|hotstar\.com\/in\/search|jiocinema/, h));
  });
  await t('every provider in the data maps to its own site, except a short, known list shown as plain labels', async () => {
    if (MOCK || !haveWatch) return;
    const unmapped = await page.evaluate(() => Object.entries(WATCH.providers).filter(([id, p]) => !providerSite(+id, p.n)).map(([, p]) => p.n).sort());
    // these have no official site we are sure of, so they render as plain labels (not links)
    const allowed = ['CosmoGo', 'Club Illico', 'VI movies and tv', 'JustWatch TV Store', 'Fawesome', 'Hollywood Suite Amazon Channel', 'Starz Roku Premium Channel', 'Hollywood Suite'];
    const unexpected = unmapped.filter(n => !allowed.includes(n) && !/ Amazon Channel$/.test(n));
    assert.deepEqual(unexpected, []);
    assert.ok(unmapped.length <= 12, unmapped.join(', '));
  });
  await t('provider links: Netflix / Prime / YouTube search the title, others open the service home page', async () => {
    if (!(MOCK || haveWatch)) return;
    const r = await page.evaluate(() => {
      const it = ITEM_BY_ID.get('p3b-9');   // Spider-Man: Far From Home
      return { nf: providerUrl(8, 'Netflix', it), yt: providerUrl(192, 'YouTube', it), pv: providerUrl(10, 'Amazon Video', it), jh: providerUrl(2336, 'JioHotstar', it), jhHome: providerUrl(2336, 'JioHotstar', ITEM_BY_ID.get('a3')), ch: providerUrl(1794, 'Starz Amazon Channel', it),
               unknown: providerUrl(99999, 'Nobody', it), season: searchTitle({ title: 'Agents of S.H.I.E.L.D. — Season 5 (Eps 1–19)' }), sp: searchTitle({ title: 'Special: The Punisher — One Last Kill' }) };
    });
    assert.equal(r.nf, 'https://www.netflix.com/search?q=Spider-Man%3A%20Far%20From%20Home');
    assert.match(r.yt, /^https:\/\/www\.youtube\.com\/results\?search_query=Spider-Man/);
    assert.match(r.pv, /^https:\/\/www\.primevideo\.com\/search/);
    assert.equal(r.jh, 'https://www.hotstar.com/in/movies/spider-man-far-from-home/1271663449/watch');   // the title's own JioHotstar page
    assert.match(r.ch, /primevideo\.com/);
    assert.equal(r.jhHome, 'https://www.jiohotstar.com/');      // not found on JioHotstar → its home page
    assert.equal(r.unknown, null);
    assert.equal(r.season, 'Agents of S.H.I.E.L.D.');
    assert.equal(r.sp, 'The Punisher — One Last Kill');
  });
  await t('JioHotstar data: every link is a real /in/movies|shows/<name>/<id> page, and the buttons use it', async () => {
    const hs = JSON.parse(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/BEGIN HOTSTAR DATA \*\/(\{[\s\S]*?\})\/\* END HOTSTAR/)[1]);
    if (!hs.links) return;                                    // script not run yet
    const ids = new Set(ITEMS.map(i => i.id));
    for (const [id, p] of Object.entries(hs.links)) { assert.ok(ids.has(id), 'unknown item ' + id); assert.match(p, /^\/in\/(movies|shows)\/[a-z0-9-]+\/\d+(\/watch)?$/, id); }
    assert.ok(Object.keys(hs.links).length >= 100, 'few JioHotstar links');
    if (MOCK) return;
    await page.evaluate(() => document.querySelector('.card[data-item="p1-1"] .card-art').click());
    await page.waitForSelector('#detail[open]');
    await page.selectOption('#region-select', 'IN');           // JioHotstar is an India service
    const hrefs = await page.$$eval('#detail a.prov', a => a.map(x => x.href));
    assert.ok(hrefs.includes('https://www.hotstar.com' + hs.links['p1-1']), hrefs.join('\n'));
    await page.keyboard.press('Escape');
  });
  if (MOCK) {
    await t('a provider with no known site is a plain label, not a link', async () => {
      await page.evaluate(() => document.querySelector('.card[data-item="p1-1"] .card-art').click());
      await page.waitForSelector('#detail[open]');
      await page.selectOption('#region-select', 'US');
      const el = await page.$('#detail .prov.is-static');
      assert.ok(el, 'Mystery Service should render as a static label');
      assert.equal(await el.evaluate(n => n.tagName), 'SPAN');
      await page.keyboard.press('Escape');
    });
  }
  await t('every detail panel has an IMDb link (sampled across all phases)', async () => {
    await page.reload(); await page.waitForSelector('#app:not([inert])');
    const sample = ITEMS.filter((_, i) => i % 9 === 0).map(i => i.id);
    for (const id of sample) {
      await page.evaluate(i => document.querySelector(`.card[data-item="${i}"] .card-art`).click(), id);
      await page.waitForSelector('#detail[open]');
      assert.match(await page.getAttribute('.imdb-btn', 'href'), /^https:\/\/www\.imdb\.com\//, id);
      await page.keyboard.press('Escape');
    }
  });
  await t('footer credits JustWatch next to TMDB', async () => {
    const txt = await page.textContent('.footer');
    assert.match(txt, /JustWatch/);
    assert.ok(await page.$('.footer a[href="https://www.justwatch.com/"]'));
  });
  await t('no console errors', async () => assert.deepEqual(problems.filter(p => !/tmdb\.org/.test(p)), []));
  await ctx.close();
}

/* ════════════════════════════════════════════════════════
   4. KEYBOARD + FOCUS
════════════════════════════════════════════════════════ */
console.log('\nKeyboard & focus');
{
  const { ctx, page } = await newPage(VIEWPORTS[2]);
  await goto(page, '#watchlist');
  await t('skip link is the first tab stop and jumps to <main>', async () => {
    await page.keyboard.press('Tab');
    assert.match(await page.evaluate(() => document.activeElement.className), /skip-link/);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => location.hash), '#main');
    await page.goto(BASE + '#watchlist');
  });
  await t('items are reachable with Tab; Space toggles; focus ring is visible', async () => {
    const btn = page.locator('.card[data-item="p1-2"] [data-toggle]');
    await btn.focus();
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
    const ring = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return { style: cs.outlineStyle, w: parseFloat(cs.outlineWidth) }; });
    assert.ok(ring.style !== 'none' && ring.w >= 2, JSON.stringify(ring));
    await page.keyboard.press('Space');
    assert.equal((await stored(page))['p1-2'], true);
    assert.equal(await btn.getAttribute('aria-pressed'), 'true');
    assert.ok(await page.evaluate(() => document.activeElement.matches('[data-toggle]')), 'focus stayed on the button');
    await page.keyboard.press('Enter');
    assert.equal((await stored(page))['p1-2'], false);
  });
  await t('detail panel traps focus; Tab stays inside; closes with Escape', async () => {
    await page.locator('.card[data-item="p1-1"] .card-art').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#detail[open]');
    for (let i = 0; i < 8; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('#detail')), 'focus reached the page behind the dialog'); }
    await page.keyboard.press('Escape');
  });
  await ctx.close();
}

/* ════════════════════════════════════════════════════════
   5. MOTION, SPLASH, PARTICLES
════════════════════════════════════════════════════════ */
console.log('\nMotion');
{
  let c = await newPage(VIEWPORTS[0], { splashSeen: false, seed: false });
  await c.page.goto(BASE);
  await t('splash shows on a first visit …', async () => assert.ok(await c.page.isVisible('#splash')));
  await shot(c.page, 'splash');
  await t('… and any key press skips it right away', async () => {
    const t0 = Date.now();
    await c.page.keyboard.press('Space');
    await c.page.waitForSelector('#app:not([inert])', { timeout: 1500 });
    assert.ok(Date.now() - t0 < 1000);
    await c.page.waitForFunction(() => document.getElementById('splash').classList.contains('hidden'));
  });
  await c.ctx.close();

  c = await newPage(VIEWPORTS[0], { splashSeen: false, seed: false });
  await c.page.goto(BASE);
  await t('splash ends by itself in under 2 seconds', async () => {
    const t0 = Date.now();
    await c.page.waitForSelector('#app:not([inert])', { timeout: 3000 });
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0}ms`);
  });
  await c.ctx.close();

  c = await newPage(VIEWPORTS[0], { splashSeen: false, seed: false, reducedMotion: 'reduce' });
  await c.page.goto(BASE);
  await t('prefers-reduced-motion: no splash, no transitions longer than ~0ms', async () => {
    assert.ok(!(await c.page.isVisible('#splash')));
    const d = await c.page.evaluate(() => getComputedStyle(document.querySelector('.card') || document.body).transitionDuration);
    assert.ok(parseFloat(d) < 0.01, d);
  });
  await c.ctx.close();

  c = await newPage(VIEWPORTS[2]);
  await c.page.addInitScript(() => { window.__raf = 0; const o = window.requestAnimationFrame; window.requestAnimationFrame = f => { window.__raf++; return o(f); }; });
  await goto(c.page);
  await t('particle canvas animates, and stops when the tab is hidden', async () => {
    await c.page.waitForTimeout(400);
    const a = await c.page.evaluate(() => window.__raf);
    assert.ok(a > 5, 'raf calls ' + a);
    await c.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await c.page.waitForTimeout(100);
    const b = await c.page.evaluate(() => window.__raf);
    await c.page.waitForTimeout(500);
    const d = await c.page.evaluate(() => window.__raf);
    assert.ok(d - b <= 1, `still running while hidden: ${d - b}`);
    await c.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
    await c.page.waitForTimeout(300);
    assert.ok((await c.page.evaluate(() => window.__raf)) > d + 3, 'did not resume');
  });
  await c.ctx.close();
}

/* ════════════════════════════════════════════════════════
   6. STATS: COUNTDOWN
════════════════════════════════════════════════════════ */
console.log('\nStats');
{
  let c = await newPage(VIEWPORTS[2], { clock: '2026-12-10T12:00:00' });
  await goto(c.page, '#stats');
  await t('countdown before the date: "8 days until release"', async () => {
    assert.equal((await c.page.textContent('.countdown-num')).trim(), '8');
    assert.match(await c.page.textContent('.countdown-unit'), /days until release/);
    assert.match(await c.page.textContent('#doom-body'), /December 18, 2026/);
  });
  await c.ctx.close();
  c = await newPage(VIEWPORTS[2], { clock: '2026-12-21T12:00:00' });
  await goto(c.page, '#stats');
  await t('countdown after the date: "3 days since the scheduled release"', async () => {
    assert.equal((await c.page.textContent('.countdown-num')).trim(), '3');
    assert.match(await c.page.textContent('.countdown-unit'), /since the scheduled release/);
  });
  await t('fan rank + type + phase breakdown render', async () => {
    assert.match(await c.page.textContent('.rank-name'), /Recruit/);
    assert.equal(await c.page.$$eval('#type-pills > div', e => e.length), 4);
    assert.equal(await c.page.$$eval('#phase-bdown .phase-s-card', e => e.length), 15);
  });
  const HAS_DATA = MOCK || !fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('/* BEGIN TMDB DATA */{}/* END TMDB DATA */');
  await t('hours: ' + (HAS_DATA ? 'computed from runtimes' : 'honestly shows "no data yet" when TMDB data is absent'), async () => {
    const txt = await c.page.textContent('#hours-grid');
    if (HAS_DATA) assert.match(txt, /~\d/); else assert.match(txt, /—/);
  });
  await c.ctx.close();
}

/* ════════════════════════════════════════════════════════
   7. ACCESSIBILITY (axe-core) + CLS
════════════════════════════════════════════════════════ */
console.log('\nAccessibility');
if (axeSource) {
  for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
    for (const pg of ['home', 'watchlist', 'stats']) {
      const c = await newPage(vp);
      await goto(c.page, '#' + pg);
      await c.page.waitForTimeout(700);
      await c.page.evaluate(src => { (0, eval)(src); }, axeSource);
      await t(`axe: ${pg} @ ${vp.n}px — no WCAG 2.x A/AA violations`, async () => {
        const r = await c.page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }));
        const v = r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')}`);
        assert.deepEqual(v, []);
      });
      await c.ctx.close();
    }
  }
  const c = await newPage(VIEWPORTS[2]);
  await goto(c.page, '#watchlist');
  await c.page.click('.card[data-item="p1-1"] .card-art');
  await c.page.waitForSelector('#detail[open]');
  await c.page.evaluate(src => { (0, eval)(src); }, axeSource);
  await t('axe: detail dialog — no violations', async () => {
    const r = await c.page.evaluate(() => axe.run(document.getElementById('detail'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
    assert.deepEqual(r.violations.map(x => `${x.id}: ${x.nodes[0].target.join(' ')}`), []);
  });
  await c.ctx.close();
} else {
  console.log('  (axe-core not found — skipped. `npm i axe-core` somewhere on NODE_PATH to enable)');
}
} // end !IMAGES_ONLY

if (MOCK) {
  // fresh browser process for the image tests — keeps peak memory low in small sandboxes
  await browser.close();
  browser = await chromium.launch();
  const c = await newPage(VIEWPORTS[0]);
  await c.page.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver(l => l.getEntries().forEach(e => { if (!e.hadRecentInput) window.__cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
  });
  await goto(c.page, '#watchlist');
  await c.page.waitForTimeout(500);
  for (let y = 0; y < 6000; y += 500) { await c.page.evaluate(v => window.scrollTo(0, v), y); await c.page.waitForTimeout(120); }
  await t('layout shift while posters load and you scroll is ~0 (CLS < 0.02)', async () => {
    const cls = await c.page.evaluate(() => window.__cls);
    assert.ok(cls < 0.02, 'CLS ' + cls.toFixed(4));
  });
  await t('poster images come from image.tmdb.org at w342 (cards)', async () => {
    const srcs = await c.page.$$eval('.card img.poster-img', e => e.slice(0, 5).map(x => x.src));
    srcs.forEach(s => assert.match(s, /^https:\/\/image\.tmdb\.org\/t\/p\/w342\//));
    assert.ok(await c.page.$$eval('.card img.poster-img', e => e.every(x => x.loading === 'lazy')));
  });
  await c.ctx.close();
  const f = await newPage(VIEWPORTS[0]);
  await f.page.route('**/mock-p1-3.svg', r => r.abort());   // registered after the mock handler, so it wins
  await goto(f.page, '#watchlist');
  await f.page.waitForSelector('.card[data-item="p1-3"]', { state: 'attached' });
  await t('failed image falls back to the styled title card', async () => {
    await f.page.locator('.card[data-item="p1-3"]').scrollIntoViewIfNeeded();
    await f.page.waitForSelector('.card[data-item="p1-3"] .poster-fallback', { state: 'visible', timeout: 5000 });
    // the <img> is lazy: wait until the browser actually requests it, fails, and the app drops it
    await f.page.waitForFunction(() => !document.querySelector('.card[data-item="p1-3"] img'), null, { timeout: 8000 });
    // count, never assert on an ElementHandle: a failing deepEqual would try to serialise the whole handle graph
    assert.equal(await f.page.locator('.card[data-item="p1-3"] img').count(), 0, 'broken <img> should be removed');
  });
  await f.ctx.close();
}

await browser.close();
server.close();
console.log(`\n${passes} passed, ${failures} failed.  Screenshots: ${OUT}`);
process.exit(failures ? 1 : 0);
