// The flat map on both pages: MapLibre on the graphics card, OpenFreeMap basemap, our coverage on top.
// From afar the land is dotted; zooming in turns that into a detailed map.
import * as maplibregl from '/vendor/maplibre-gl-6.23.1/maplibre-gl.mjs';

import { get, cov, countries, zoneName } from '/js/coverage.js?v=3';

const LAND = /^(background|water|landcover_glacier|landcover_ice_shelf|boundary_2|boundary_disputed)$/;
const NAMES = /^label_country_/;
// The basemap writes Australia's name in the middle of the continent, beside the part we cover, so it gets its place here.
const PLACED = { AU: [145.5, -25] };
// From afar these are a pixel or two, hard to see or hit, so they also get a dot.
const ISLES = { RE: [55.54, -21.13], GP: [-61.45, 16.15], MQ: [-61.02, 14.65], FO: [-6.9, 62.07], MU: [57.55, -20.25], SG: [103.82, 1.35], HK: [114.15, 22.35], MO: [113.55, 22.16], MT: [14.4, 35.9] };
const placed = (split = [], ids = null) => Object.entries(PLACED).filter(([id]) => !split.includes(id) && (!ids || ids.includes(id))).map(([id, coordinates]) => ({ type: 'Feature', properties: { name: cov.countries[id].name }, geometry: { type: 'Point', coordinates } }));
const others = (split = []) => ['!', ['in', ['get', 'iso_a2'], ['literal', [...Object.keys(PLACED), ...split]]]];

// dots.json keeps the land as rows of evenly spaced dots: the row's height, then runs of first dot and count.
const landDots = ({ cols, rows }) => rows.flatMap(([y, ...runs]) => {
  const lat = (Math.atan(Math.sinh((y * 2 * Math.PI) / cols)) * 180) / Math.PI, row = [];
  for (let i = 0; i < runs.length; i += 2) for (let k = 0; k < runs[i + 1]; k++) row.push([((runs[i] + k) * 360) / cols - 180, lat]);
  return row;
});
// The zoom at which so many degrees fit across a width in pixels.
export const zoomFor = (degrees, width) => Math.log2((Math.max(width, 320) * 360) / degrees / 512); // a tab opened in the background may not have a size yet

// Where a zone's name goes: the middle of its widest part, near half its height.
function middle(polys) {
  const box = (r) => r.reduce(([a, b, c, d], [x, y]) => [Math.min(a, x), Math.min(b, y), Math.max(c, x), Math.max(d, y)], [999, 999, -999, -999]);
  const size = (r) => { const [a, b, c, d] = box(r); return (c - a) * (d - b); };
  const ring = polys.map((p) => p[0]).reduce((a, b) => (size(b) > size(a) ? b : a)), [, y0, , y1] = box(ring);
  let best = [0, ring[0]];
  for (let k = 1; k < 16; k++) {
    const y = y0 + ((y1 - y0) * k) / 16, xs = [];
    for (let i = 1; i < ring.length; i++) { const [p, q] = [ring[i - 1], ring[i]]; if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1])); }
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 2) { const s = (xs[i] - xs[i - 1]) * (1.2 - Math.abs(k - 8) / 8); if (s > best[0]) best = [s, [(xs[i] + xs[i - 1]) / 2, y]]; }
  }
  return best[1];
}

// target(feature) says what the pointer is on: { country } or { country, zone }. pick(target) is called on a click, with null beside every country.
export async function makeMap(wrap, { names, target, pick, detail = true, info = 'bottom-right', ...options }) {
  // It opens dotted; the detailed map comes in when zooming closer than that.
  const whole = detail ? options.zoom + 0.3 : 20, close = whole + 0.7;
  const fade = (far, near) => ['interpolate', ['linear'], ['zoom'], whole, far, close, near];
  const [style, geo, dots] = await Promise.all([get('https://tiles.openfreemap.org/styles/positron'), get('/data/areas.json?v=21'), get('/data/dots.json')]);
  geo.features = geo.features.filter((f) => countries[f.properties.country]); // without those switched off in off.js
  const areas = geo.features;
  // Keep only what helps: land, water, borders and names. Calmer to look at, and far less to draw.
  style.layers = style.layers.filter((l) => LAND.test(l.id) || (names && NAMES.test(l.id)));
  const near = { background: { 'background-color': '#f3f3f3', 'background-opacity': fade(0, 1) }, water: { 'fill-color': '#dfe5e9', 'fill-opacity': fade(0, 1) },
    boundary_2: { 'line-color': '#bcbcbc', 'line-opacity': fade(0, 1) }, boundary_disputed: { 'line-opacity': fade(0, 1) } };
  for (const l of style.layers) l.paint = { ...l.paint, ...(near[l.id] || (l.type === 'fill' && { 'fill-opacity': fade(0, 1) })) };
  // Country names in English; white where the country is filled in. Whole zoom numbers, because MapLibre only works out mixed styles at those.
  const inked = (ids) => {
    const lit = ['match', ['get', 'iso_a2'], Object.keys(cov.countries).filter((id) => !cov.countries[id].soon && (!ids || ids.includes(id))), true, false];
    return { 'text-color': ['case', lit, '#ffffff', '#6b6b6b'], 'text-halo-color': ['case', lit, 'rgba(10,10,10,0.55)', '#f3f3f3'], 'text-halo-width': 1, 'text-opacity': ['interpolate', ['linear'], ['zoom'], Math.ceil(whole), ['case', lit, 1, 0], Math.ceil(whole) + 1, 1] };
  };
  const named = style.layers.filter((l) => NAMES.test(l.id)).map((l) => [l.id, l.filter]);
  for (const l of style.layers) if (NAMES.test(l.id)) {
    l.filter = ['all', l.filter, others()];
    l.layout = { ...l.layout, 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']], 'text-font': ['Noto Sans Regular'] };
    l.paint = inked(null);
  }
  style.sources.dots = { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: landDots(dots) } } };
  style.sources.areas = { type: 'geojson', data: geo, promoteId: 'zone' };
  style.sources.isles = { type: 'geojson', promoteId: 'zone', data: { type: 'FeatureCollection', features: areas.flatMap((a) => (ISLES[a.properties.zone] ? [{ ...a, geometry: { type: 'Point', coordinates: ISLES[a.properties.zone] } }] : [])) } };
  const when = (state, yes, no) => ['case', ['boolean', ['feature-state', state], false], yes, no];
  // Under the water, so the coastline is always the basemap's own.
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0,
    { id: 'dots', type: 'circle', source: 'dots', maxzoom: close, paint: { 'circle-color': '#aab3b8', 'circle-opacity': fade(1, 0), 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0.22, 8, 0.22 * 256] } },
    { id: 'edge', type: 'line', source: 'areas', maxzoom: close, paint: { 'line-color': '#ffffff', 'line-width': 4, 'line-opacity': fade(1, 0) } },
    { id: 'sheet', type: 'fill', source: 'areas', layout: { visibility: 'none' }, paint: { 'fill-color': '#ffffff' } }, // keeps the dots from showing through countries that are faded for the grid
    { id: 'areas', type: 'fill', source: 'areas',
    paint: { 'fill-color': ['to-color', ['feature-state', 'color'], '#cfd5d8'], 'fill-opacity': when('hover', 0.78, when('dim', 0.3, 1)) } }, // coloured by paint()
    { id: 'isles', type: 'circle', source: 'isles', maxzoom: 6, paint: { 'circle-radius': 4.5, 'circle-stroke-width': 1, 'circle-stroke-color': '#ffffff', 'circle-color': ['to-color', ['feature-state', 'color'], '#cfd5d8'], 'circle-opacity': when('hover', 0.78, when('dim', 0.3, 1)) } });
  // White borders around the zones of the countries that are split up, filled in by split().
  style.sources.splits = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'splits', type: 'line', source: 'splits', paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.8, 5, 2.5] } });
  style.sources.zonenames = { type: 'geojson', data: { type: 'FeatureCollection', features: names ? placed() : [] } };
  style.layers.push({ id: 'zonenames', type: 'symbol', source: 'zonenames', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-max-width': 7 },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(10,10,10,0.55)', 'text-halo-width': 1 } });
  const map = new maplibregl.Map({ container: wrap.querySelector('.canvas'), style, dragRotate: false, pitchWithRotate: false, minZoom: 1, maxZoom: 7, attributionControl: false, ...options });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), info); // who made the map, behind a small button
  wrap.querySelector('.maplibregl-ctrl-attrib').classList.add('maplibregl-compact'); // closed from the start: MapLibre only opens it while adding this class itself
  map.touchZoomRotate.disableRotation();
  let lines = null, faded = false; // the transmission grid, once asked for
  let hovered = [], shown = '', kept = null; // kept: the only countries on the map, or null for all
  const setState = (ids, state) => ids.forEach((id) => { map.setFeatureState({ source: 'areas', id }, state); if (ISLES[id]) map.setFeatureState({ source: 'isles', id }, state); });
  const shapes = (t) => areas.filter((a) => (t.zone ? a.properties.zone === t.zone : a.properties.country === t.country)).map((a) => a.properties.zone);
  const hover = (e) => {
    const t = e && target(e.features[0].properties), ids = t ? shapes(t) : [];
    map.getCanvas().style.cursor = t ? 'pointer' : '';
    if (ids.join() !== hovered.join()) { setState(hovered, { hover: false }); setState(ids, { hover: true }); hovered = ids; }
  };
  map.on('mousemove', ['areas', 'isles'], hover);
  map.on('mouseleave', ['areas', 'isles'], () => hover(null));
  map.on('click', (e) => { const [f] = map.queryRenderedFeatures(e.point, { layers: ['areas', 'isles'] }); pick(f ? target(f.properties) : null); });
  await new Promise((ok) => map.once('style.load', ok)); // colours need not wait for the basemap's tiles
  return {
    map,
    // Colour a country, or one zone of it.
    paint(t, color) { setState(shapes(t), { color }); },
    // Keep only these countries on the map; null brings all of them back.
    only(ids) {
      if (String(ids) === String(kept)) return;
      kept = ids;
      shown = '-'; // the names below go with it
      for (const l of ['edge', 'sheet', 'areas', 'isles']) map.setFilter(l, ids && ['in', ['get', 'country'], ['literal', ids]]);
      const paint = inked(ids);
      for (const [layer] of named) for (const k of Object.keys(paint)) map.setPaintProperty(layer, k, paint[k]);
    },
    // Draw the borders between the zones of these countries.
    // A zone can be made of several regions: an edge found twice within one zone lies inside it and is left out.
    split(ids) {
      if (ids.join() === shown) return;
      shown = ids.join();
      const lines = [], zones = [];
      for (const a of areas) if (ids.includes(a.properties.country)) {
        zones.push({ type: 'Feature', properties: { name: zoneName(a.properties.zone) }, geometry: { type: 'Point', coordinates: middle(a.geometry.coordinates) } });
        const edges = new Map();
        for (const poly of a.geometry.coordinates) for (const ring of poly) for (let i = 1; i < ring.length; i++) {
          const [p, q] = [ring[i - 1], ring[i]], key = [p, q].map(String).sort().join(' ');
          edges.set(key, edges.has(key) ? null : [p, q]);
        }
        let last = null; // join edges that follow each other into one line
        for (const e of edges.values()) if (e) { if (last && String(last.at(-1)) === String(e[0])) last.push(e[1]); else lines.push((last = [...e])); }
      }
      map.getSource('zonenames').setData({ type: 'FeatureCollection', features: names ? [...placed(ids, kept), ...zones] : zones });
      for (const [layer, filter] of named) map.setFilter(layer, ['all', filter, others(ids)]);
      map.getSource('splits').setData({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } });
    },
    // The transmission grid over the map: the countries fade behind it, and the map can be brought closer.
    async grid(on) {
      if (on === faded) return;
      faded = on;
      const [h, d, a] = on ? [0.45, 0.12, 0.32] : [0.78, 0.3, 1];
      map.setPaintProperty('areas', 'fill-opacity', when('hover', h, when('dim', d, a)));
      map.setLayoutProperty('sheet', 'visibility', on ? 'visible' : 'none');
      map.setMaxZoom(on ? 10 : 7);
      if (on) lines ||= import('/js/gridlayer.js?v=3').then((m) => m.gridLayer(map, wrap));
      const show = await lines?.catch((e) => { lines = null; faded = false; throw e; });
      show?.(faded);
    },
    // Let one country or zone stand out from the rest; null clears it.
    mark(t) {
      setState(areas.map((a) => a.properties.zone), { dim: Boolean(t) });
      if (t) { const ids = shapes(t); setState(ids.length ? ids : shapes({ country: t.country }), { dim: false }); }
    },
    frame(id, padding, duration = 900) { // a country, or one zone
      const b = new maplibregl.LngLatBounds();
      for (const a of areas) if (a.properties.country === id || a.properties.zone === id) for (const poly of a.geometry.coordinates) for (const p of poly[0]) b.extend(p);
      if (!b.isEmpty()) map.fitBounds(b, { padding, maxZoom: 5.5, duration });
    },
  };
}
