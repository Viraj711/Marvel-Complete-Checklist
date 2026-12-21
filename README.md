# Marvel Checklist

A simple and interactive Marvel Cinematic Universe (MCU) checklist designed to help fans track their viewing progress across movies, Disney+ series, specials, and sagas.

## Features

- Poster-first grid: every title is a poster card with its order number, type, year, platform badge and a watched toggle
- Home page with an overall progress ring and an "Up Next" card (one-tap "Mark watched")
- Collapsible sections per phase / universe, each with `x / y`, a progress bar and "Mark phase watched" (with undo)
- Sticky filters: search, universe, type, watched status, plus grid / list view
- Detail panel (bottom sheet on mobile) with large art, overview, runtime, region-aware where-to-watch (streaming / free / rent / buy; each button opens the service directly, and JioHotstar opens the title's own page), an IMDb link and a watched toggle
- Stats page: progress by type and phase, hours watched / left, a countdown to *Avengers: Doomsday*, and a fan rank
- Shareable progress image (no poster art)
- Keyboard accessible, respects `prefers-reduced-motion`
- Runs entirely in the browser — static HTML/CSS/JS, no build step, login or backend
- Progress is saved in your browser's localStorage (`marvel-watchlist-v3`) and never leaves your device

## Live Demo

https://viraj711.github.io/Marvel-Complete-Checklist/

## Poster art

Posters, IMDb ids and where-to-watch data come from TMDB (watch data by JustWatch) and are added by scripts you run locally with your own API key — see [`tools/README.md`](tools/README.md). Until you run it, cards show a styled title card instead of a poster.

## Technologies Used

- HTML, CSS and JavaScript (single `index.html`, unminified, with section comments)
- Self-hosted fonts in `fonts/` (Bebas Neue and Inter, both SIL OFL)

## Credits

This product uses the TMDB API but is not endorsed or certified by TMDB. Where-to-watch data is provided by JustWatch via TMDB.
