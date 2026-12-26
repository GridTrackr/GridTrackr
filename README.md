# GridTrackr

Live at https://gridtrackr.com

A world map of live power generation by fuel and load, straight from grid operators, cleaned into one format with the source and licence on every series. Datasets and countries are added one at a time as we get access.

- **Landing page** `public/index.html`, `public/js/home.js`: what GridTrackr is, with an interactive globe.
- **Map page** `public/map.html` (served at `/map`), `public/js/explore.js`: click a country for 48 hours of generation and load. The time step is one setting for the whole page, and times are in the visitor's own time zone.
- **Look** `public/css/site.css`: black on white in Inter; colour is used only for covered countries and fuels.
- **API** `src/worker.js` serves `GET /api/power?zone=DK1` (one zone) and `?country=DK` (all its zones added together): generation by fuel and load, last 48 h, finest resolution, cached 5 minutes. Fetchers for each source are in `src/sources.js`.
- **Map** MapLibre GL JS (in `public/vendor`, BSD-3) with OpenFreeMap's Positron basemap. The coloured areas are `public/data/areas.json`, built with `scripts/build-areas.py` from Natural Earth.

## Local preview

`python scripts/dev.py` serves the site on http://localhost:8765 and reloads the page whenever a file is saved (CSS changes apply without a reload). On localhost the page runs the data code from `src/sources.js` directly, so the charts show real data.

## Adding a country

1. Add a fetcher to `src/sources.js` and list it in `SOURCES`.
2. Add the country and its source to `public/data/coverage.json`.

## Deploy

Cloudflare Workers Builds deploys every push to `main` with `npx wrangler deploy` (config in `wrangler.jsonc`). Secrets such as `EIA_KEY` go under the Worker's *Settings → Variables and Secrets*.

The earlier EU gas storage page and its daily AGSI+ workflow are in git history (before this commit) for when gas is added back.
