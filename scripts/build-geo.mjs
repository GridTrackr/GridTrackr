// Builds public/data/europe-geo.json: pre-projected SVG paths for each country,
// so the browser needs no map library. Run once (or when changing the projection):
//   npm install && npm run build-geo
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';
import { geoAzimuthalEqualArea, geoPath, geoCentroid } from 'd3-geo';
import { COUNTRIES } from './countries.mjs';

const require = createRequire(import.meta.url);
const topo = JSON.parse(await readFile(require.resolve('world-atlas/countries-50m.json'), 'utf8'));
const all = feature(topo, topo.objects.countries).features;

const W = 1000, H = 900;
// Clip to a lon/lat box around Europe so Russia etc. don't dominate.
const projection = geoAzimuthalEqualArea().rotate([-12, -52]).scale(1350).translate([W * 0.47, H * 0.52]).clipExtent([[0, 0], [W, H]]);
const path = geoPath(projection);
const round = (d) => d && d.replace(/(\d+\.\d{1})\d+/g, '$1');

// Hand-placed label points where the centroid lands badly (overseas territories, long shapes).
const LABEL_AT = { FR: [2.5, 46.6], NO: [9, 61], GB: [-1.8, 52.8], RU: [36, 58], SE: [15, 62], FI: [26, 63], HR: [16.3, 45.6], IT: [12.5, 43], GR: [22, 39.5] };

const out = [];
for (const c of COUNTRIES) {
  const f = all.find((g) => g.id === c.num) || (c.nameMatch && all.find((g) => g.properties.name === c.nameMatch));
  if (!f) { console.warn('missing geometry for', c.iso2); continue; }
  const d = round(path(f));
  if (!d) continue;
  const [cx, cy] = projection(LABEL_AT[c.iso2] || geoCentroid(f)) || [0, 0];
  out.push({ id: c.iso2, name: c.name, context: !!c.context, d, label: [Math.round(cx), Math.round(cy)] });
}

await writeFile(new URL('../public/data/europe-geo.json', import.meta.url), JSON.stringify({ width: W, height: H, countries: out }));
console.log(`wrote ${out.length} countries`);
