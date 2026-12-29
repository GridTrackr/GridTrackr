// The switch "Grid": lines and substations of the transmission grid over the map, loaded the first time it is turned on.
import { get, esc } from '/js/coverage.js?v=3';
import { network } from '/js/network.js?v=1';

const DC = '#d6006c', wide = (z3, z7, z10) => ['interpolate', ['linear'], ['zoom'], 3, z3, 7, z7, 10, z10];
// From kV, its name in the key, colour, and widths at zoom 3, 7 and 10.
const CLASSES = [[0, '220–275 kV', '#8a8a8a', 0.4, 1.1, 2], [300, '300–330 kV', '#4d4d4d', 0.6, 1.5, 2.6], [380, '380 kV and up', '#0a0a0a', 0.8, 2, 3.4]];
const step = (pick) => ['step', ['get', 'voltage_kv'], pick(CLASSES[0]), ...CLASSES.slice(1).flatMap((c) => [c[0], pick(c)])];
const words = (p) => [p.kind === 'hvdc' ? `${p.voltage_kv} kV DC` : `${p.voltage_kv} kV`, p.kind === 'hvdc' ? `${p.capacity_mw.toLocaleString('en-GB')} MW` : p.circuits > 1 && `${p.circuits} circuits`, `${Math.round(p.length_km) || '<1'} km`, p.cable && p.kind !== 'hvdc' && 'cable'].filter(Boolean).join(' · ');

export async function gridLayer(map, wrap) {
  const g = await get('/data/grid.json?v=2'), { features } = network(g);
  map.addSource('grid', { type: 'geojson', data: { type: 'FeatureCollection', features }, attribution: `<a href="${esc(g.source.url)}" target="_blank" rel="noopener">${esc(g.source.credit)}</a>` });
  const under = map.getStyle().layers.find((l) => l.type === 'symbol')?.id, layout = { 'line-cap': 'round', 'line-join': 'round' }; // names stay on top
  map.addLayer({ id: 'grid-ac', type: 'line', source: 'grid', filter: ['==', ['get', 'kind'], 'line'], layout: { ...layout, 'line-sort-key': ['get', 'voltage_kv'] }, paint: { 'line-color': step((c) => c[2]), 'line-width': wide(step((c) => c[3]), step((c) => c[4]), step((c) => c[5])) } }, under);
  map.addLayer({ id: 'grid-dc', type: 'line', source: 'grid', filter: ['==', ['get', 'kind'], 'hvdc'], layout, paint: { 'line-color': DC, 'line-width': wide(1.2, 2.4, 3.6) } }, under);
  map.addLayer({ id: 'grid-sub', type: 'circle', source: 'grid', minzoom: 5.5, filter: ['==', ['get', 'kind'], 'substation'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5.5, 1.2, 7, 2.2, 10, 4.5], 'circle-color': '#ffffff', 'circle-stroke-color': '#0a0a0a', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 5.5, 0.6, 10, 1.4] } }, under);

  const key = document.createElement('div'), tip = document.createElement('div');
  key.className = 'gridkey';
  key.innerHTML = `${CLASSES.map(([, name, colour, , w]) => `<span><i style="border-top:${w + 0.5}px solid ${colour}"></i>${name}</span>`).join('')}<span><i style="border-top:3px solid ${DC}"></i>DC link</span>
    <small>Source: <a href="${esc(g.source.url)}" target="_blank" rel="noopener">OpenStreetMap</a> (<a href="${esc(g.source.licence_url)}" target="_blank" rel="noopener">ODbL</a>)</small>`;
  tip.className = 'tip gridtip';
  tip.hidden = true;
  wrap.append(key, tip);
  // What the pointer is on, within a few pixels.
  map.on('mousemove', ({ point: { x, y } }) => {
    const [f] = shown ? map.queryRenderedFeatures([[x - 3, y - 3], [x + 3, y + 3]], { layers: ['grid-sub', 'grid-dc', 'grid-ac'] }) : [];
    tip.hidden = !f;
    if (!f) return;
    const p = f.properties, volts = p.kind === 'substation' && JSON.parse(p.voltages_kv);
    tip.textContent = volts ? `Substation${volts.length ? ` · ${volts.join('/')} kV` : ''}` : words(p);
    tip.style.top = `${y + 14}px`;
    tip.style.left = `${Math.min(x + 14, wrap.clientWidth - tip.offsetWidth - 8)}px`;
  });
  map.on('mouseout', () => { tip.hidden = true; });
  let shown = true;
  return (yes) => {
    shown = yes;
    for (const id of ['grid-ac', 'grid-dc', 'grid-sub']) map.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none');
    key.hidden = !yes;
    if (!yes) tip.hidden = true;
  };
}
