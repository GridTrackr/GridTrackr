// The globe on both pages: MapLibre on the graphics card, OpenFreeMap basemap, our coverage on top.
// From afar it is a white ball with dotted land; zooming in turns that into a detailed map.
import * as maplibregl from '/vendor/maplibre-gl-6.23.1/maplibre-gl.mjs';

import { get, cov, countries } from '/js/coverage.js';

const LAND = /^(background|water|landcover_glacier|landcover_ice_shelf|boundary_2|boundary_disputed)$/;
const NAMES = /^label_country_/;

// globe.json keeps the land as rows of dots: latitude, dots around the globe, then runs of first dot and count.
const landDots = (data) => data.land.flatMap(([y, n, ...runs]) => {
  const row = [];
  for (let i = 0; i < runs.length; i += 2) for (let k = 0; k < runs[i + 1]; k++) row.push([((runs[i] + k) * 360) / n - 180, y]);
  return row;
});
// How large the globe looks on screen at a zoom (MapLibre's camera has a 36.87 degree lens). globeZoom() is the reverse.
const globeRadius = (zoom, lat, h) => { const d = 1.5 * h, R = (512 * 2 ** zoom) / (2 * Math.PI * Math.cos((lat * Math.PI) / 180)); return (d * R) / Math.sqrt(d * d + 2 * d * R); };

// The zoom at which the whole globe shows with the given radius on screen (MapLibre's camera has a 36.87 degree lens).
export const globeZoom = (radius, lat, h) => {
  const d = 1.5 * h, a = radius * radius, R = (a * d + radius * d * Math.sqrt(a + d * d)) / (d * d);
  return Math.log2((R * 2 * Math.PI * Math.cos((lat * Math.PI) / 180)) / 512);
};

// target(feature) says what the pointer is on: { country } or { country, zone }. pick(target) is called on a click.
export async function makeMap(wrap, { names, target, pick, detail = true, ...options }) {
  // It opens on the whole globe. The detailed map comes in just beyond the zoom that size has at the equator (the zoom number changes with latitude).
  const whole = detail ? options.zoom - Math.log2(Math.cos((options.center[1] * Math.PI) / 180)) + 0.05 : 20, close = whole + 0.7;
  const fade = (far, near) => ['interpolate', ['linear'], ['zoom'], whole, far, close, near];
  const [style, geo, globe] = await Promise.all([get('https://tiles.openfreemap.org/styles/positron'), get('/data/areas.json'), get('/data/globe.json')]);
  const areas = geo.features;
  // Keep only what helps: land, water, borders and names. Calmer to look at, and far less to draw.
  style.layers = style.layers.filter((l) => LAND.test(l.id) || (names && NAMES.test(l.id)));
  const near = { background: { 'background-color': '#f3f3f3', 'background-opacity': fade(0, 1) }, water: { 'fill-color': '#dfe5e9', 'fill-opacity': fade(0, 1) },
    boundary_2: { 'line-color': '#bcbcbc', 'line-opacity': fade(0, 1) }, boundary_disputed: { 'line-opacity': fade(0, 1) } };
  for (const l of style.layers) l.paint = { ...l.paint, ...(near[l.id] || (l.type === 'fill' && { 'fill-opacity': fade(0, 1) })) };
  // Country names in English; white where the country is filled in.
  const lit = ['match', ['get', 'iso_a2'], Object.keys(cov.countries).filter((id) => !cov.countries[id].soon), true, false];
  for (const l of style.layers) if (NAMES.test(l.id)) {
    l.layout = { ...l.layout, 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']], 'text-font': ['Noto Sans Regular'] };
    l.paint = { 'text-color': ['case', lit, '#ffffff', '#6b6b6b'], 'text-halo-color': ['case', lit, 'rgba(10,10,10,0.55)', '#f3f3f3'], 'text-halo-width': 1, 'text-opacity': fade(['case', lit, 1, 0], 1) };
  }
  const line = (c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
  style.sources.dots = { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: landDots(globe) } } };
  style.sources.lines = { type: 'geojson', data: { type: 'FeatureCollection', features: [
    ...Array.from({ length: 24 }, (_, k) => line(Array.from({ length: 57 }, (_, i) => [k * 15 - 180, -84 + i * 3]))),
    ...Array.from({ length: 11 }, (_, k) => line(Array.from({ length: 121 }, (_, i) => [i * 3 - 180, k * 15 - 75])))] } };
  style.sources.areas = { type: 'geojson', data: geo, promoteId: 'zone' };
  const when = (state, yes, no) => ['case', ['boolean', ['feature-state', state], false], yes, no];
  // Under the water, so the coastline is always the basemap's own.
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0,
    { id: 'lines', type: 'line', source: 'lines', maxzoom: close, paint: { 'line-color': '#e9ecee', 'line-opacity': fade(1, 0) } },
    { id: 'dots', type: 'circle', source: 'dots', maxzoom: close, paint: { 'circle-color': '#aab3b8', 'circle-opacity': fade(1, 0), 'circle-pitch-alignment': 'map', 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0.7, 1.5, 1.2, 5, 13.4] } },
    { id: 'edge', type: 'line', source: 'areas', maxzoom: close, paint: { 'line-color': '#ffffff', 'line-width': 4, 'line-opacity': fade(1, 0) } },
    { id: 'areas', type: 'fill', source: 'areas',
    paint: { 'fill-color': ['to-color', ['feature-state', 'color'], '#cfd5d8'], 'fill-opacity': when('hover', 0.78, when('dim', 0.3, 1)) } }); // coloured by paint()
  // White borders around the zones of a country that is split up, filled in by split().
  style.sources.splits = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'splits', type: 'line', source: 'splits', paint: { 'line-color': '#ffffff', 'line-width': 2.5 } });
  style.projection = { type: 'globe' };
  // The ball: a shaded circle behind the see-through canvas, and one in front that lets everything pale towards the edge.
  const balls = ['ball', 'ball rim'].map((c) => Object.assign(document.createElement('div'), { className: c }));
  wrap.prepend(balls[0]);
  wrap.querySelector('.canvas').after(balls[1]);
  const map = new maplibregl.Map({ container: wrap.querySelector('.canvas'), style, dragRotate: false, pitchWithRotate: false, minZoom: 0, maxZoom: 7, ...options });
  map.touchZoomRotate.disableRotation();
  let size = 0;
  const roll = () => {
    const h = wrap.clientHeight, z = map.getZoom(), r = Math.round(2 * globeRadius(z, map.getCenter().lat, h));
    if (r === size) return;
    size = r;
    for (const b of balls) { b.style.width = b.style.height = `${r}px`; b.style.opacity = Math.max(0, Math.min(1, (close - z) * 2)); }
  };
  map.on('move', roll); map.on('resize', () => { size = 0; roll(); }); roll();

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
