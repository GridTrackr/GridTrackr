// The map on the map page: MapLibre on the graphics card, OpenFreeMap basemap, our coverage on top.
import * as maplibregl from '/vendor/maplibre-gl-6.23.1/maplibre-gl.mjs';

import { get, cov, countries } from '/js/coverage.js';

const LAND = /^(background|water|landcover_glacier|landcover_ice_shelf|boundary_2|boundary_disputed)$/;
const NAMES = /^label_country_/;

// The zoom at which the whole globe shows with the given radius on screen (MapLibre's camera has a 36.87 degree lens).
export const globeZoom = (radius, lat, h) => {
  const d = 1.5 * h, a = radius * radius, R = (a * d + radius * d * Math.sqrt(a + d * d)) / (d * d);
  return Math.log2((R * 2 * Math.PI * Math.cos((lat * Math.PI) / 180)) / 512);
};

// target(feature) says what the pointer is on: { country } or { country, zone }. pick(target) is called on a click.
export async function makeMap(wrap, { names, target, pick, ...options }) {
  const [style, geo] = await Promise.all([get('https://tiles.openfreemap.org/styles/positron'), get('/data/areas.json')]);
  const areas = geo.features;
  // Keep only what helps: land, water, borders and names. Calmer to look at, and far less to draw.
  style.layers = style.layers.filter((l) => LAND.test(l.id) || (names && NAMES.test(l.id)));
  const paint = { background: ['background-color', '#f3f3f3'], water: ['fill-color', '#dfe5e9'], boundary_2: ['line-color', '#bcbcbc'] };
  for (const l of style.layers) if (paint[l.id]) l.paint = { ...l.paint, [paint[l.id][0]]: paint[l.id][1] };
  // Country names in English; white where the country is filled in.
  const lit = ['match', ['get', 'iso_a2'], Object.keys(cov.countries).filter((id) => !cov.countries[id].soon), true, false];
  for (const l of style.layers) if (NAMES.test(l.id)) {
    l.layout = { ...l.layout, 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']], 'text-font': ['Noto Sans Regular'] };
    l.paint = { 'text-color': ['case', lit, '#ffffff', '#6b6b6b'], 'text-halo-color': ['case', lit, 'rgba(10,10,10,0.55)', '#f3f3f3'], 'text-halo-width': 1 };
  }
  style.sources.areas = { type: 'geojson', data: geo, promoteId: 'zone' };
  const when = (state, yes, no) => ['case', ['boolean', ['feature-state', state], false], yes, no];
  // Under the water, so the coastline is always the basemap's own.
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'areas', type: 'fill', source: 'areas',
    paint: { 'fill-color': ['to-color', ['feature-state', 'color'], '#cfd5d8'], 'fill-opacity': when('hover', 0.78, when('dim', 0.3, 1)) } }); // coloured by paint()
  // White borders around the zones of a country that is split up, filled in by split().
  style.sources.splits = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'splits', type: 'line', source: 'splits', paint: { 'line-color': '#ffffff', 'line-width': 2.5 } });
  style.projection = { type: 'globe' };
  const map = new maplibregl.Map({ container: wrap.querySelector('.canvas'), style, dragRotate: false, pitchWithRotate: false, minZoom: 1, maxZoom: 7, ...options });
  map.touchZoomRotate.disableRotation();

  let hovered = [], shown = null;
  const setState = (ids, state) => ids.forEach((id) => map.setFeatureState({ source: 'areas', id }, state));
  const shapes = (t) => areas.filter((a) => (t.zone ? a.properties.zone === t.zone : a.properties.country === t.country)).map((a) => a.properties.zone);
  const hover = (e) => {
    const t = e && target(e.features[0].properties), ids = t ? shapes(t) : [];
    map.getCanvas().style.cursor = t ? 'pointer' : '';
    if (ids.join() !== hovered.join()) { setState(hovered, { hover: false }); setState(ids, { hover: true }); hovered = ids; }
  };
  map.on('mousemove', 'areas', hover);
  map.on('mouseleave', 'areas', () => hover(null));
  map.on('click', 'areas', (e) => pick(target(e.features[0].properties)));
  await new Promise((ok) => map.once('style.load', ok)); // colours need not wait for the basemap's tiles
  return {
    map,
    // Colour a country, or one zone of it.
    paint(t, color) { setState(shapes(t), { color }); },
    // Draw the borders between the zones of one country; null for none.
    // A zone can be made of several regions: an edge found twice within one zone lies inside it and is left out.
    split(id) {
      if (id === shown) return;
      shown = id;
      const lines = [];
      for (const a of areas) if (a.properties.country === id) {
        const edges = new Map();
        for (const poly of a.geometry.coordinates) for (const ring of poly) for (let i = 1; i < ring.length; i++) {
          const [p, q] = [ring[i - 1], ring[i]], key = [p, q].map(String).sort().join(' ');
          edges.set(key, edges.has(key) ? null : [p, q]);
        }
        let last = null; // join edges that follow each other into one line
        for (const e of edges.values()) if (e) { if (last && String(last.at(-1)) === String(e[0])) last.push(e[1]); else lines.push((last = [...e])); }
      }
      map.getSource('splits').setData({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } });
    },
    // Let one country or zone stand out from the rest; null clears it.
    mark(t) {
      setState(areas.map((a) => a.properties.zone), { dim: Boolean(t) });
      if (t) { const ids = shapes(t); setState(ids.length ? ids : shapes({ country: t.country }), { dim: false }); }
    },
    frame(id, padding, duration = 900) {
      const b = new maplibregl.LngLatBounds();
      for (const a of areas) if (a.properties.country === id) for (const poly of a.geometry.coordinates) for (const p of poly[0]) b.extend(p);
      map.fitBounds(b, { padding, maxZoom: 5.5, duration });
    },
  };
}
