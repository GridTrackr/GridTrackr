# GridTrackr

Live at https://gridtrackr.com

A world map of live power generation by fuel and load, straight from grid operators, cleaned into one format with the source and licence on every series. Datasets and countries are added one at a time as we get access.

- **Page** `public/index.html`, `public/js/home.js`, `public/css/home.css`: the map lights up countries in `public/data/coverage.json`; click one for its last 48 hours of generation and load. Map shading is the wind and solar share of the latest reading. The design is black on white in Inter; colour is used only for the map shading and the fuels.
- **API** `src/worker.js` serves `GET /api/power?zone=DK1` (one zone) and `?country=DK` (all its zones added together): generation by fuel and load, last 48 h, finest resolution, cached 5 minutes. Fetchers for each source are in `src/sources.js`.
- **Map shapes** `public/data/world-geo.json`, built with `python -I scripts/build-world-geo.py countries-50m.json public/data/world-geo.json` (Natural Earth via world-atlas).

## Local preview

`python scripts/dev.py` serves the site on http://localhost:8765 and reloads the page whenever a file is saved (CSS changes apply without a reload). On localhost the page runs the data code from `src/sources.js` directly, so the charts show real data.

## Adding a country

1. Add a fetcher to `src/sources.js` and list it in `SOURCES`.
2. Add the country and its source to `public/data/coverage.json`.

## Deploy

Cloudflare Workers Builds deploys every push to `main` with `npx wrangler deploy` (config in `wrangler.jsonc`). Secrets such as `EIA_KEY` go under the Worker's *Settings → Variables and Secrets*.

The earlier EU gas storage page and its daily AGSI+ workflow are in git history (before this commit) for when gas is added back.
