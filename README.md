# GridTrackr

Live at https://gridtrackr.com

A world map of live power generation by fuel and load, straight from grid operators, cleaned into one format with the source and licence on every series. Datasets and countries are added one at a time as we get access.

- **Landing page** `public/index.html`, `public/js/home.js`: what GridTrackr is, with the same map as the map page (`public/js/map.js`; its dotted land is built with `scripts/build-dots.py`) and a grid behind it (`public/js/grid.js`).
- **Map page** `public/map.html` (served at `/map`), `public/js/explore.js`: click a country for its generation and load; click beside it to close. The bar at the bottom (`public/js/period.js`) sets the period and has a strip of dates to glide through; the menu above the charts sets the time step for the whole page. Fuel icons are in `public/js/icons.js`. Countries take the colour of their largest power source over that period. Times are in the visitor's own time zone.
- **Look** `public/css/site.css`: black on white in Inter; colour is used only for covered countries and fuels.
- **API** `src/worker.js` serves `GET /api/power?zone=DK1` (one zone) and `?country=DK` (all its zones added together): generation by fuel and load, last 48 h, finest resolution, cached 5 minutes. Add `&from=…&to=…` for up to 8 days in the past; `&daily=1` gives daily totals for the US regions, up to 400 days at a time. Fetchers for each source are in `src/sources.js`.
- **History** `public/data/history/<zone>.json`: daily averages for the month, year and all-years views, built with `scripts/history.py` and brought up to date every morning by `.github/workflows/history.yml`.
- **Store** the KV namespace `gridtrackr-data` (binding `GT`). A timer in the Worker runs every 5 minutes and keeps what the sources themselves do not: Australia's newest files (AEMO) and Taiwan's current figures (Taipower, one entry per day). Every 10 minutes it also keeps those of Romania, Lithuania and Bosnia (and Moldova, now off: its site refuses our server), whose operators show only the present (one entry per UTC day, `eu:YYYY-MM-DD`).
- **New Zealand** the source files are too large to read on request, so `scripts/nz.py` turns them into one small file per month (`public/data/nz`) in the daily job.
- **Great Britain** Elexon measures only the transmission grid, so NESO's half-hourly estimates of solar and small wind on local networks are added to generation and to load. `scripts/history.py` keeps them per month in `public/data/gb`; the timer reads the last days from NESO every half hour.
- **Australia** AEMO publishes rooftop solar apart from the plants, per half hour; it is added to solar and to demand.
- **Map** MapLibre GL JS (in `public/vendor`, BSD-3) with OpenFreeMap's Positron basemap. The coloured areas are `public/data/areas.json`, built with `scripts/build-areas.py` from Natural Earth, and after it `scripts/build-us-regions.py` for EIA's 13 regions (whole counties, so their borders are approximate).

## Local preview

`python scripts/dev.py` serves the site on http://localhost:8765 and reloads the page whenever a file is saved (CSS changes apply without a reload). On localhost the page runs the data code from `src/sources.js` directly, so the charts show real data.

## Adding a country

1. Add a fetcher to `src/europe.js` or `src/sources.js` (shared helpers are in `src/common.js`) and list it in `ALL` in `src/sources.js`.
2. Add the country and its source to `public/data/coverage.json`.
3. Add a reader to `scripts/history.py` and run it with `--full <country>`. A source that needs a key (Finland, the US) is read through the live site's own API, so the daily job needs no keys.
4. Add its outline to `scripts/build-areas.py`. A country whose total comes from the source itself, and not from adding up its zones, has `"whole": true` in `coverage.json`.

Where an operator gives one figure for several fuels ("thermal"), `scripts/fuels.py` fetches the monthly split from Eurostat into `public/data/fuels.json`; `inside()` in `public/js/power.js` says which row it belongs to.

## Taking a country off

`python scripts/off.py PL` takes Poland off the map, the API and the daily update, and deletes its stored history. Commit and push. `--on` puts it back. Sources marked "No licence stated" in `coverage.json` have not given written permission; take a country off as soon as its operator asks.

## Deploy

Cloudflare Workers Builds deploys every push to `main` with `npx wrangler deploy` (config in `wrangler.jsonc`). Secrets (`EIA_KEY`, `FINGRID_KEY`, and for Italy `TERNA_KEY` and `TERNA_SECRET`) go under the Worker's *Settings → Variables and Secrets*.

The earlier EU gas storage page and its daily AGSI+ workflow are in git history (before this commit) for when gas is added back.
