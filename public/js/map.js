// The flat map on both pages: MapLibre on the graphics card, OpenFreeMap basemap, our coverage on top.
// From afar the land is dotted; zooming in turns that into a detailed map.
import * as maplibregl from '/vendor/maplibre-gl-6.23.1/maplibre-gl.mjs';

import { get, cov, countries } from '/js/coverage.js';

const LAND = /^(background|water|landcover_glacier|landcover_ice_shelf|boundary_2|boundary_disputed)$/;
const NAMES = /^label_country_/;

// dots.json keeps the land as rows of evenly spaced dots: the row's height, then runs of first dot and count.
const landDots = ({ cols, rows }) => rows.flatMap(([y, ...runs]) => {
  const lat = (Math.atan(Math.sinh((y * 2 * Math.PI) / cols)) * 180) / Math.PI, row = [];
  for (let i = 0; i < runs.length; i += 2) for (let k = 0; k < runs[i + 1]; k++) row.push([((runs[i] + k) * 360) / cols - 180, lat]);
  return row;
});
// The zoom at which so many degrees fit across a width in pixels.
export const zoomFor = (degrees, width) => Math.log2((width * 360) / degrees / 512);

// target(feature) says what the pointer is on: { country } or { country, zone }. pick(target) is called on a click, with null beside every country.
export async function makeMap(wrap, { names, target, pick, detail = true, info = 'bottom-right', ...options }) {
  // It opens dotted; the detailed map comes in when zooming closer than that.
  const whole = detail ? options.zoom + 0.3 : 20, close = whole + 0.7;
  const fade = (far, near) => ['interpolate', ['linear'], ['zoom'], whole, far, close, near];
  const [style, geo, dots] = await Promise.all([get('https://tiles.openfreemap.org/styles/positron'), get('/data/areas.json'), get('/data/dots.json')]);
  const areas = geo.features;
  // Keep only what helps: land, water, borders and names. Calmer to look at, and far less to draw.
  style.layers = style.layers.filter((l) => LAND.test(l.id) || (names && NAMES.test(l.id)));
  const near = { background: { 'background-color': '#f3f3f3', 'background-opacity': fade(0, 1) }, water: { 'fill-color': '#dfe5e9', 'fill-opacity': fade(0, 1) },
    boundary_2: { 'line-color': '#bcbcbc', 'line-opacity': fade(0, 1) }, boundary_disputed: { 'line-opacity': fade(0, 1) } };
  for (const l of style.layers) l.paint = { ...l.paint, ...(near[l.id] || (l.type === 'fill' && { 'fill-opacity': fade(0, 1) })) };
  // Country names in English; white where the country is filled in. Whole zoom numbers, because MapLibre only works out mixed styles at those.
  const lit = ['match', ['get', 'iso_a2'], Object.keys(cov.countries).filter((id) => !cov.countries[id].soon), true, false];
  // Germany and Luxembourg are one price zone with one set of figures: one name, and no border between them.
  for (const l of style.layers) if (NAMES.test(l.id)) {
    l.filter = ['all', l.filter, ['!=', ['get', 'iso_a2'], 'LU']];
    l.layout = { ...l.layout, 'text-field': ['match', ['get', 'iso_a2'], 'DE', 'Germany and Luxembourg', ['coalesce', ['get', 'name_en'], ['get', 'name']]], 'text-font': ['Noto Sans Regular'] };
    l.paint = { 'text-color': ['case', lit, '#ffffff', '#6b6b6b'], 'text-halo-color': ['case', lit, 'rgba(10,10,10,0.55)', '#f3f3f3'], 'text-halo-width': 1, 'text-opacity': ['interpolate', ['linear'], ['zoom'], Math.ceil(whole), ['case', lit, 1, 0], Math.ceil(whole) + 1, 1] };
  }
  style.sources.dots = { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: landDots(dots) } } };
  style.sources.areas = { type: 'geojson', data: geo, promoteId: 'zone' };
  const when = (state, yes, no) => ['case', ['boolean', ['feature-state', state], false], yes, no];
  // Under the water, so the coastline is always the basemap's own.
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0,
    { id: 'dots', type: 'circle', source: 'dots', maxzoom: close, paint: { 'circle-color': '#aab3b8', 'circle-opacity': fade(1, 0), 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0.22, 8, 0.22 * 256] } },
    { id: 'edge', type: 'line', source: 'areas', maxzoom: close, paint: { 'line-color': '#ffffff', 'line-width': 4, 'line-opacity': fade(1, 0) } },
    { id: 'areas', type: 'fill', source: 'areas',
    paint: { 'fill-color': ['to-color', ['feature-state', 'color'], '#cfd5d8'], 'fill-opacity': when('hover', 0.78, when('dim', 0.3, 1)) } }); // coloured by paint()
  // White borders around the zones of a country that is split up, filled in by split().
  style.sources.splits = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'splits', type: 'line', source: 'splits', paint: { 'line-color': '#ffffff', 'line-width': 2.5 } });
  // The basemap's borders do not always say whose they are, so the one between Germany and Luxembourg is painted over.
  const NONE = '#cfd5d8', mix = (hex, part) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * part + 243 * (1 - part))).join(',')})`;
  const both = areas.find((a) => a.properties.zone === 'DE-LU'), once = new Set(), seam = [];
  for (const poly of both.geometry.coordinates) for (const ring of poly) for (let i = 1; i < ring.length; i++) {
    const line = [ring[i - 1], ring[i]], key = line.map(String).sort().join(' ');
    if (once.has(key)) seam.push(line); else once.add(key);
  }
  style.sources.seam = { type: 'geojson', promoteId: 'zone', data: { type: 'Feature', properties: { zone: 'DE-LU' }, geometry: { type: 'MultiLineString', coordinates: seam } } };
  const cover = (id, paint) => ({ id, type: 'line', source: 'seam', layout: { 'line-join': 'round' }, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 9, 5.1, 14, 7, 26], ...paint } });
  style.layers.splice(style.layers.findIndex((l) => l.id === 'boundary_2') + 1, 0, 
    // Solid colours, already mixed with the background: see-through lines would show darker where they cross.
    cover('seam', { 'line-color': when('hover', ['to-color', ['feature-state', 'hovered'], mix(NONE, 0.78)], when('dim', ['to-color', ['feature-state', 'dimmed'], mix(NONE, 0.3)], ['to-color', ['feature-state', 'color'], NONE])) }));
  const map = new maplibregl.Map({ container: wrap.querySelector('.canvas'), style, dragRotate: false, pitchWithRotate: false, minZoom: 1, maxZoom: 7, attributionControl: false, ...options });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), info); // who made the map, behind a small button
  wrap.querySelector('.maplibregl-ctrl-attrib').classList.add('maplibregl-compact'); // closed from the start: MapLibre only opens it while adding this class itself
  map.touchZoomRotate.disableRotation();
  let hovered = [], shown = null;
  const setState = (ids, state) => ids.forEach((id) => { map.setFeatureState({ source: 'areas', id }, state); if (id === 'DE-LU') map.setFeatureState({ source: 'seam', id }, state.color ? { ...state, hovered: mix(state.color, 0.78), dimmed: mix(state.color, 0.3) } : state); });
  const shapes = (t) => areas.filter((a) => (t.zone ? a.properties.zone === t.zone : a.properties.country === t.country)).map((a) => a.properties.zone);
  const hover = (e) => {
    const t = e && target(e.features[0].properties), ids = t ? shapes(t) : [];
    map.getCanvas().style.cursor = t ? 'pointer' : '';
    if (ids.join() !== hovered.join()) { setState(hovered, { hover: false }); setState(ids, { hover: true }); hovered = ids; }
  };
  map.on('mousemove', 'areas', hover);
  map.on('mouseleave', 'areas', () => hover(null));
  map.on('click', (e) => { const [f] = map.queryRenderedFeatures(e.point, { layers: ['areas'] }); pick(f ? target(f.properties) : null); });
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
