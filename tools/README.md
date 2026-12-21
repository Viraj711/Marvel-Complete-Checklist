# Tools

Developer scripts. **None of these are loaded by the website** — the site is still a single static `index.html` (no build step, login or backend).

## 1. Add poster art (one-time, run on your own machine)

`fetch-tmdb.mjs` looks up every title on [TMDB](https://www.themoviedb.org/) and writes poster / backdrop paths, a short overview and runtimes into the generated block of `index.html` (between `/* BEGIN TMDB DATA */` and `/* END TMDB DATA */`). It never touches the `phases` array.

```bash
# get a free key at https://www.themoviedb.org/settings/api  (v3 key or v4 read token both work)
export TMDB_API_KEY=your_key_here
node tools/fetch-tmdb.mjs --dry-run     # preview: writes nothing to index.html
node tools/fetch-tmdb.mjs               # do it
```

Needs Node 18+. The key is read from the environment only — it is never written to `index.html`, the report or the cache. Don't commit it.

**Matching is conservative.** A title is matched on normalised title + year + movie/TV type. Only exact matches are written. Anything uncertain or missing goes to `tools/tmdb-report.md` (git-ignored, regenerated every run) — nothing is guessed.

**Reviewing the report.** For each probable or unmatched title the report shows the candidates and a ready-to-paste line. Check it against TMDB, then copy the lines you approve into `tools/tmdb-overrides.json`:

```json
{
  "overrides": {
    "p1-3":  { "type": "movie", "id": 1726 },
    "p3b-9": { "type": "tv", "id": 1234, "season": 2 },
    "sv9":   { "none": true }
  }
}
```

(`type` is `movie` or `tv`; `season` is optional; `{ "none": true }` means "TMDB has nothing for this" and stops it being listed. The ids above are only examples — use the lines the report gives you.)

and re-run `node tools/fetch-tmdb.mjs` (cached responses make this fast). Repeat until the report is empty or you're happy with what's left; unmatched titles simply show the styled title card.

**Other flags:** `--refresh` ignores the cache · `--only p1-1,p1-2` limits the run to some item ids · `--html path` targets another file.

**Season items** (`— Season 2`, `(Eps 1–6)`…) get that season's poster and an episodes × runtime estimate. `p3b-4` (the whole-season "alternate numbering" entry) gets no runtime so Season 5 hours aren't counted twice.

Then commit `index.html`. Images are loaded from `image.tmdb.org` at view time (w342 for cards, w780 for the detail panel); nothing is downloaded into the repo.

## 2. Where to watch + IMDb links (re-run any time)

`fetch-watch.mjs` uses the TMDB ids that step 1 already stored — nothing is matched or guessed — and fetches each title's **IMDb id** and **where to watch** (TMDB watch providers; the data is supplied by JustWatch) for India, US, UK, Canada and Australia. It writes them between `/* BEGIN WATCH DATA */` and `/* END WATCH DATA */` in `index.html`.

```bash
export TMDB_API_KEY=your_key_here
node tools/fetch-watch.mjs --dry-run    # preview + summary, writes nothing
node tools/fetch-watch.mjs              # write it
node tools/fetch-watch.mjs --refresh --regions IN,US   # ignore the cache / pick regions
```

Streaming catalogues change often, so re-run this now and then (and commit `index.html`); the page shows the "updated" date. The site picks the visitor's region from their browser language (falling back to the time zone, then US) and lets them change it in a title's detail panel.

Provider chips go **straight to the service** (never through TMDB or JustWatch, which some networks block). TMDB doesn't supply per-service links, so `index.html` has a `PROVIDER_SITE` table mapping each provider id to its own site: Netflix, Prime Video, YouTube and Google Play open a search for the title, the rest open the service's home page, and a provider with no official site in the table is shown as a plain label. If a new provider shows up after a re-run, add it to `PROVIDER_SITE` (the e2e test lists any that are unmapped). A title with no IMDb id on TMDB (two old shorts) gets an IMDb *search* link instead. Until this script has been run, the old static platform badges are shown and link to a JustWatch search.

JustWatch attribution is required by TMDB and is in the footer and detail panel.

### JioHotstar: open the title's own page

The generic provider chip would only open JioHotstar's home page, so `fetch-hotstar.mjs` finds each title's own page. It reads JioHotstar's **public sitemaps** (the ones listed in its `robots.txt`; no search, no scraping, no key) and matches only the titles the watch data says are on JioHotstar in India. The result goes between `/* BEGIN HOTSTAR DATA */` and `/* END HOTSTAR DATA */` in `index.html`: item id → `/in/movies|shows/<name>/<id>` (movies use the `/watch` page when there is one; seasons open the whole show).

```bash
node tools/fetch-hotstar.mjs --dry-run   # preview, writes nothing (report in tools/hotstar-report.md)
node tools/fetch-hotstar.mjs             # write it
```

Matching is deliberately strict: only an exact name (optionally with the year, or with "marvel-s-" in front) is written. A match that needed the title changed (e.g. "Fantastic Four (Fant4stic)"), a name used by two pages, and titles not in the sitemap are **listed in the report, not written**; those buttons open JioHotstar's home page. To accept one, put it in `tools/hotstar-overrides.json` (the report prints the line to copy):

```json
{ "overrides": { "ff4": { "path": "/in/movies/fantastic-four/1770001020" }, "xyz": { "none": true } } }
```

JioHotstar pages are drawn in the browser, so a page can't be checked by fetching it: the sitemap is the source of truth. Re-run this after `fetch-watch.mjs`.

## 3. Checks

```bash
node tools/verify-data.mjs          # every ORIGINAL title/item still present, unchanged, same order (only the ADDED/CHANGED lists in the script may differ); storage key unchanged
node tools/test-fetch-tmdb.mjs      # tests the TMDB script against a mock server (no network, no key)
node tools/test-fetch-watch.mjs     # same for the where-to-watch / IMDb script
node tools/test-fetch-hotstar.mjs   # same for the JioHotstar page-link script (mock sitemaps)
node tools/e2e.mjs                  # browser checks + screenshots at 375/768/1440 (needs Playwright + Chromium)
node tools/e2e.mjs --mock-posters   # same, with fake poster data injected (layout/CLS/lazy-load/fallback checks)
node tools/e2e.mjs --images-only    # just the poster-image tests
```

`e2e.mjs` finds Playwright through `NODE_PATH`; if `axe-core` can be resolved it also runs the accessibility audit. Screenshots go to `tools/.e2e-out/` (override with `E2E_OUT=dir`).
