# GridTrackr

Live at https://gridtrackr.com

A public website with a live, interactive map of European gas storage, in the spirit of Electricity Maps. A self-serve API comes later.

- **Landing page** `public/index.html`: a world map of data coverage (power and gas layers, click a country for its datasets, sources and licences), then datasets, API and sources sections. Coverage lives in `public/data/coverage.json`; the map shapes in `public/data/world-geo.json` are built with `python -I scripts/build-world-geo.py countries-50m.json public/data/world-geo.json` (Natural Earth via world-atlas).
- **Live map** `public/map/`: every European country coloured by how full its gas storage is. Hover for a quick read, click for details (fill level, TWh in storage, daily net flow, change vs. a year ago, 12-month chart). Links like `/map/#DE` open a country directly.
- **Data** `public/data/storage.json`: written daily by a GitHub Action from [GIE AGSI+](https://agsi.gie.eu).

It is a plain static site: no framework, no build step, no runtime libraries.

## Run locally

```sh
npm run dev           # serves public/ on http://localhost:8080
```

Until the API key is set up, `public/data/storage.json` holds **made-up sample data** (the site shows a banner saying so). Regenerate it with `npm run sample-data`.

## Real data

1. Register for a free API key at https://agsi.gie.eu/account.
2. In GitHub: *Settings → Secrets and variables → Actions → New repository secret*, name `AGSI_API_KEY`.
3. Run the **Update gas data** workflow once from the *Actions* tab. After that it runs every evening after AGSI+ publishes and commits the new file.

Locally: `AGSI_API_KEY=... npm run fetch-data`.

## Deploy to Cloudflare Pages

*Workers & Pages → Create → Pages → Connect to Git*, pick this repo, then:

| Setting | Value |
| --- | --- |
| Framework preset | None |
| Build command | *(leave empty)* |
| Build output directory | `public` |

Every data commit from the workflow triggers a fresh deploy. Add a custom domain later under *Custom domains*; nothing in the code depends on the domain.

## Map geometry

`public/data/europe-geo.json` holds pre-projected SVG paths built from Natural Earth (via `world-atlas`). Rebuild only if you change the projection or country list in `scripts/`:

```sh
npm install && npm run build-geo
```

## Layout

```
public/            static site (deploy this folder)
  index.html       landing page
  map/index.html   interactive map
  js/, css/        front-end code
  data/            storage.json (daily) and europe-geo.json (static)
scripts/           data fetch, sample data, map geometry builder
.github/workflows/ daily data update
```
