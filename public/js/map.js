// The map used on both pages: MapLibre on the graphics card, OpenFreeMap basemap, our coverage on top.
import * as maplibregl from '/vendor/maplibre-gl-6.23.1/maplibre-gl.mjs';

const get = (url, init) => fetch(url, init).then((r) => { if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); });
export const cov = await get('/data/coverage.json', { cache: 'no-cache' });
export const countries = Object.fromEntries(Object.entries(cov.countries).filter(([id]) => id !== 'LU')); // Germany and Luxembourg are one zone
export const zonesOf = (id) => countries[id]?.zones || [];
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const small = () => innerWidth <= 860;

const LAND = /^(background|water|landcover_glacier|landcover_ice_shelf|boundary_2|boundary_disputed)$/;
const NAMES = /^label_country_/;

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
    l.paint = { 'text-color': ['case', lit, '#ffffff', '#6b6b6b'], 'text-halo-color': ['case', lit, '#07382e', '#f3f3f3'], 'text-halo-width': 1 };
  }
  style.sources.areas = { type: 'geojson', data: geo, promoteId: 'zone' };
  const when = (state, yes, no) => ['case', ['boolean', ['feature-state', state], false], yes, no];
  const soon = Object.keys(countries).filter((id) => countries[id].soon);
  const base = ['match', ['get', 'country'], soon.length ? soon : ['-'], '#a9cfc4', '#0f7a64'];
  // Under the water, so the coastline is always the basemap's own.
  style.layers.splice(style.layers.findIndex((l) => l.id === 'water'), 0, { id: 'areas', type: 'fill', source: 'areas',
    paint: { 'fill-color': when('sel', '#07382e', when('hover', '#0b5648', base)) } });
  style.projection = { type: 'globe' };
  const map = new maplibregl.Map({ container: wrap.querySelector('.canvas'), style, dragRotate: false, pitchWithRotate: false, minZoom: 1, maxZoom: 7, ...options });
  map.touchZoomRotate.disableRotation();

  const tip = wrap.querySelector('.tip');
  let hovered = [];
  const setState = (ids, state) => ids.forEach((id) => map.setFeatureState({ source: 'areas', id }, state));
  const shapes = (t) => areas.filter((a) => (t.zone ? a.properties.zone === t.zone : a.properties.country === t.country)).map((a) => a.properties.zone);
  const hover = (e) => {
    const t = e && target(e.features[0].properties), ids = t ? shapes(t) : [];
    map.getCanvas().style.cursor = t ? 'pointer' : '';
    if (ids.join() !== hovered.join()) { setState(hovered, { hover: false }); setState(ids, { hover: true }); hovered = ids; }
    tip.style.display = t ? 'block' : 'none';
    if (!t) return;
    tip.textContent = t.zone ? cov.zones[t.zone].name : countries[t.country].name + (countries[t.country].soon ? ', coming soon' : '');
    tip.style.transform = `translate(${Math.min(e.point.x + 14, wrap.clientWidth - tip.offsetWidth - 8)}px, ${Math.min(e.point.y + 14, wrap.clientHeight - tip.offsetHeight - 8)}px)`;
  };
  map.on('mousemove', 'areas', hover);
  map.on('mouseleave', 'areas', () => hover(null));
  map.on('click', 'areas', (e) => pick(target(e.features[0].properties)));
  await new Promise((ok) => map.once('load', ok));
  return {
    map,
    // Draw one country or zone darker than the rest; null clears it.
    mark(t) {
      setState(areas.map((a) => a.properties.zone), { sel: false });
      if (t) { const ids = shapes(t); setState(ids.length ? ids : shapes({ country: t.country }), { sel: true }); }
    },
    frame(id, padding, duration = 900) {
      const b = new maplibregl.LngLatBounds();
      for (const a of areas) if (a.properties.country === id) for (const poly of a.geometry.coordinates) for (const p of poly[0]) b.extend(p);
      map.fitBounds(b, { padding, maxZoom: 5.5, duration });
    },
  };
}
