# GridTrackr

Live at https://gridtrackr.com

A world map of live power generation by fuel and load, straight from grid operators, cleaned into one format with the source and licence on every series. Datasets and countries are added one at a time as we get access.

- **Landing page** `public/index.html`, `public/js/home.js`: what GridTrackr is, with the same map as the map page (`public/js/map.js`; its dotted land is built with `scripts/build-dots.py`) and a grid behind it (`public/js/grid.js`).
- **Map page** `public/map.html` (served at `/map`), `public/js/explore.js`: click a country for its generation and load; click beside it to close. The bar at the bottom (`public/js/period.js`) sets the period and has a strip of dates to glide through; the menu above the charts sets the time step for the whole page. Fuel icons are in `public/js/icons.js`. Countries take the colour of their largest power source over that period. Times are in the visitor's own time zone.
- **Look** `public/css/site.css`: black on white in Inter; colour is used only for covered countries and fuels.
- **API** `src/worker.js` serves `GET /api/power?zone=DK1` (one zone) and `?country=DK` (all its zones added together): generation by fuel and load, last 48 h, finest resolution, cached 5 minutes. Add `&from=…&to=…` for up to 8 days in the past; `&daily=1` gives daily totals for the US regions, up to 400 days at a time. Fetchers for each source are in `src/sources.js`.
- **History** `public/data/history/<zone>.json`: daily averages for the month, year and all-years views, built with `scripts/history.py` and brought up to date every morning by `.github/workflows/history.yml`.
- **Store** the KV namespace `gridtrackr-data` (binding `GT`). A timer in the Worker runs every 5 minutes and keeps what the sources themselves do not: Australia's newest files (AEMO) and Taiwan's current figures (Taipower, one entry per day). Every 10 minutes it also keeps those of Romania, Lithuania and Bosnia, whose operators show only the present (one entry per UTC day, `eu:YYYY-MM-DD`).
- **New Zealand** the source files are too large to read on request, so `scripts/nz.py` turns them into one small file per month (`public/data/nz`) in the daily job.
- **Greece** IPTO publishes one spreadsheet per day the next morning; `scripts/gr.py` turns them into one small file per month (`public/data/gr`), in a job of its own.
- **North Macedonia** MEPSO publishes one PDF per day the next day, with days missing; `scripts/mk.py` turns them into one small file per month (`public/data/mk`), in the same job as Greece. Months before March 2026, and month and year views, are Eurostat's.
- **Spain** Red Eléctrica's demand page, mainland, every five minutes. Its demand and `solFot` take in solar power used on site; the difference with `sol` is taken off, as in ENTSO-E's figures. Days come from its `apidatos` service. Its legal notice asks for written permission for commercial use: `python scripts/off.py ES` takes it off.
- **Portugal** REN's open data service, the day after, quarter-hours since 2010. Mainland only.
- **Switzerland** the energy office's `energiedashboard.ch`, days only. Ask for at most a quarter at a time: longer answers come in no fixed order, so pages overlap. Days from today on are forecasts and left out.
- **Slovakia** OKTE's metered consumption, the day after; generation by fuel is Eurostat's, by month.
- **Germany** TenneT sends its plants and its load to SMARD about once a day, so until then SMARD has no German total. `tennetLate` in `src/sources.js` adds up the three other grid areas, which are there within the hour, and takes TenneT's part from the day before, scaled as the others moved since. It is marked as an estimate on the map and in the API (`est_method`); `&measured=1` leaves those readings out.
- **Italy** as a whole comes from Terna. Its seven market zones (`IT-NORD` … `IT-SARD`) are what Terna sends to ENTSO-E (`collectItaly` in `src/entsoe.js`), as Terna's own service has no generation by zone and is a day later. They leave out the power producers use on site. Their outlines are whole regions merged by `scripts/build-areas.py`. The store fills up towards 2021 month by month, and `scripts/history.py` follows it every morning.
- **Great Britain** Elexon measures only the transmission grid, so NESO's half-hourly estimates of solar and small wind on local networks are added to generation and to load. `scripts/history.py` keeps them per month in `public/data/gb`; the timer reads the last days from NESO every half hour.
- **Australia** AEMO publishes rooftop solar apart from the plants, per half hour; it is added to solar and to demand.
- **Western Australia** has a grid of its own and its own AEMO site (`src/wa.js`). Live figures come from the first 110 KB of each 5-minute dispatch file, kept in KV `au:wa`; the metered day replaces them around noon the next day. AEMO's rooftop estimate is about four days late, so it is in the daily history and not in the live view.
- **French islands, French Guiana and Corsica** EDF's live files hold one day, so the timer keeps them with the European ones (`eu:YYYY-MM-DD`), every half hour. Its hourly history covers 2019 to 2024 and gives local time marked as UTC. Martinique is off because its live solar reading is stuck day and night; the reader notices this by itself (`solar output is stuck` in the logs).
- **Uruguay** ADME makes a spreadsheet for the days asked for, since 2019.
- **Croatia** HOPS shows only the current figures, so the timer keeps them (`eu:YYYY-MM-DD`); history starts on 28 December 2026. Hydro and thermal plants are one figure, split by Eurostat's monthly shares on the map.
- **Cyprus** TSOC's page holds up to 15 days. It gives the small plants as one figure: their level after midnight counts as other, the rest as solar, which agrees with Eurostat. The north of the island is not in it.
- **Peru** COES has the names of solar and bagasse the wrong way round. The reader takes the one that is off at night as solar, so it stays right if COES corrects them.
- **Grid** the switch "Grid" draws Europe's transmission lines, DC links and substations of 220 kV and up from OpenStreetMap: `public/data/grid.json`, built by hand with `scripts/grid.py` from the extract on Zenodo, and served at `/api/grid`. This dataset is under the ODbL: whoever gets it may pass it on, and the credit and licence must stay with it. Keep it apart from all other data (no shared names or keys). Ukraine is left out.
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
