// Landing page: the grid, the globe (the same one as on the map page) and the list of places. Picking a place opens it on the map page.
import { countries, zonesOf, esc } from '/js/coverage.js';
import { makeMap, globeZoom } from '/js/map.js?v=4';
import { power, dominant } from '/js/power.js?v=2';
import { makeGrid } from '/js/grid.js?v=1';

if (countries[location.hash.slice(1).split('-')[0].toUpperCase()] || /^#DK\d$/i.test(location.hash)) location.replace(`/map${location.hash}`); // links from before the map had its own page

makeGrid(document.querySelector('.hero'));
document.getElementById('places').innerHTML = Object.keys(countries).sort((a, b) => Boolean(countries[a].soon) - Boolean(countries[b].soon) || countries[a].name.localeCompare(countries[b].name))
  .map((id) => `<li><a href="/map#${id}">${esc(countries[id].name)}</a>${countries[id].soon ? '<span>Soon</span>' : ''}</li>`).join('');

const wrap = document.getElementById('globe'), CENTER = [8, 44];
const fit = () => ({ center: CENTER, zoom: globeZoom(Math.min(wrap.clientWidth, wrap.clientHeight) * 0.45, CENTER[1], wrap.clientHeight) });
const touch = matchMedia('(hover: none)').matches;
makeMap(wrap, {
  names: true, ...fit(), minZoom: 0, attributionControl: { compact: true }, scrollZoom: false, doubleClickZoom: false, touchZoomRotate: !touch, dragPan: !touch, // the page itself must keep scrolling
  target: ({ country }) => ({ country }), pick: ({ country }) => { location.href = `/map#${country}`; },
}).then(({ map, paint }) => {
  wrap.classList.add('ready');
  new ResizeObserver(() => { map.resize(); map.jumpTo({ zoom: fit().zoom }); }).observe(wrap);
  // On a phone a sideways swipe turns the globe, up and down scrolls the page.
  let x = null;
  if (touch) {
    wrap.addEventListener('pointerdown', (e) => { x = e.clientX; });
    wrap.addEventListener('pointermove', (e) => { if (x !== null) { map.panBy([x - e.clientX, 0], { duration: 0 }); x = e.clientX; } });
    for (const t of ['pointerup', 'pointercancel']) wrap.addEventListener(t, () => { x = null; });
  }
  // Each country in the colour of its largest power source over the last 48 hours.
  for (const id of Object.keys(countries)) {
    if (countries[id].soon) continue;
    const zs = zonesOf(id), live = { kind: 'live' };
    power(zs.length > 1 ? id : zs[0], zs.length > 1, live).catch(() => power(zs[0], false, live)).then(dominant).then((top) => top && paint({ country: id }, top.color)).catch(() => {});
  }
}).catch(console.error);
