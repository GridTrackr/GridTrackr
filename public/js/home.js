// Landing page: the grid, the map (the same one as on the map page) and the list of places. Picking a place opens it on the map page.
import { cov, countries, zonesOf, esc } from '/js/coverage.js?v=3';
import { makeMap, zoomFor } from '/js/map.js?v=39';
import { power, dominant } from '/js/power.js?v=47';
import { makeGrid } from '/js/grid.js?v=3';

if (countries[location.hash.slice(1).split('-')[0].toUpperCase()] || /^#DK\d$/i.test(location.hash)) location.replace(`/map${location.hash}`); // links from before the map had its own page

makeGrid(document.querySelector('.hero'));
document.getElementById('places').innerHTML = Object.keys(countries).sort((a, b) => Boolean(countries[a].soon) - Boolean(countries[b].soon) || countries[a].name.localeCompare(countries[b].name))
  .map((id) => `<li><a href="/map#${id}">${esc(countries[id].name)}</a>${countries[id].soon ? '<span>Soon</span>' : ''}</li>`).join('');

const wrap = document.getElementById('world');
// Europe sits right of the text on a wide screen, and in the middle on a phone.
const zoom = () => zoomFor(wrap.clientWidth < 860 ? 62 : 125, wrap.clientWidth);
const world = () => zoomFor(340, wrap.clientWidth); // as far out as it goes
const start = () => ({ center: wrap.clientWidth < 860 ? [9, 50] : [-13, 47], zoom: zoom() });
let moved = false;
makeMap(wrap, {
  names: true, ...start(), minZoom: world(), doubleClickZoom: false, dragPan: false, // drag() moves it and wheel() shares the mouse wheel; the page itself must keep scrolling
  target: ({ country }) => ({ country }), pick: (t) => { if (t) location.href = `/map#${t.country}`; },
}).then(({ map, paint }) => {
  wrap.classList.add('ready');
  drag(map);
  wheel(map);
  map.on('zoomstart', (e) => { if (e.originalEvent) moved = true; });
  new ResizeObserver(() => { map.resize(); map.setMinZoom(world()); if (!moved) map.jumpTo(start()); }).observe(wrap);
  // Each country in the colour of its largest power source right now.
  for (const id of Object.keys(countries)) {
    if (countries[id].soon) continue;
    const zs = zonesOf(id), live = { kind: 'live' };
    if (countries[id].apart) { for (const z of zs) if (cov.zones[z].data.length) power(z, false, live).then((d) => dominant(d, true)).then((top) => top && paint({ country: id, zone: z }, top.color)).catch(() => {}); continue; } // no total, so each zone in its own colour
    power(zs.length > 1 ? id : zs[0], zs.length > 1, live).catch((e) => { if (countries[id].whole) throw e; return power(zs[0], false, live); }).then((d) => dominant(d, true) || (!Object.keys(d.series).length && { color: '#cfd5d8' })).then((top) => top && paint({ country: id }, top.color)).catch(() => {});
  }
}).catch(console.error);

// The mouse wheel zooms the map. Once the whole world shows, scrolling down goes on to the page as usual; so does scrolling up while the page is not at its top.
function wheel(map) {
  let last = 0; // when the map last used the wheel
  wrap.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return; // a pinch on a touchpad
    const page = e.deltaY > 0 ? map.getZoom() <= map.getMinZoom() + 0.01 : scrollY > 0;
    if (!page) { last = e.timeStamp; return; }
    e.stopPropagation(); // the map does not see it
    if (e.timeStamp - last < 250) { last = e.timeStamp; e.preventDefault(); } // the end of the same turn of the wheel must not make the page jump
  }, { capture: true, passive: false });
}

// Drag to move the map; it slides on a little after letting go. Sideways it goes all the way round.
// On an upright phone a finger moves it every way, and the page scrolls from anywhere else. Where the map fills the whole screen,
// a finger moves it sideways only, so that up and down can still scroll the page (touch-action in site.css).
function drag(map) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const upright = matchMedia('(max-width: 860px) and (min-height: 600px)'); // the same as in site.css
  let held = null, vx = 0, vy = 0, last = 0, frame = 0, tap = true;
  const move = (dx, dy) => { moved = true; map.panBy([-dx, -dy], { animate: false }); };
  const glide = (now) => {
    const dt = Math.min(50, now - last), k = Math.exp(-dt / 250);
    last = now;
    move(vx * dt, vy * dt);
    vx *= k; vy *= k;
    frame = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(glide) : 0;
  };
  const stop = () => { cancelAnimationFrame(frame); frame = 0; vx = vy = 0; };
  wrap.addEventListener('wheel', stop, { passive: true });
  wrap.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) { stop(); held = null; tap = false; wrap.classList.remove('held'); return; } // a second finger: the map zooms by itself
    if (e.button || !e.isPrimary || e.target.closest('.maplibregl-ctrl')) return;
    tap = !frame; // a press that stops the map does not open a country
    stop();
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, far: 0 };
  });
  window.addEventListener('pointermove', (e) => {
    if (held?.id !== e.pointerId) return;
    const dx = e.clientX - held.x, dy = e.pointerType === 'touch' && !upright.matches ? 0 : e.clientY - held.y, dt = Math.max(1, e.timeStamp - held.t);
    held.far += Math.hypot(dx, dy);
    Object.assign(held, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (held.far < 4) return; // still a click
    tap = false;
    wrap.classList.add('held');
    move(dx, dy);
    vx = 0.6 * (dx / dt) + 0.4 * vx; vy = 0.6 * (dy / dt) + 0.4 * vy;
  });
  const release = (e) => {
    if (held?.id !== e.pointerId) return;
    const idle = e.timeStamp - held.t > 90; // held still before letting go
    held = null;
    wrap.classList.remove('held');
    if (still || idle || tap) return;
    const cap = Math.min(1, 2 / Math.max(0.01, Math.hypot(vx, vy))); vx *= cap; vy *= cap;
    last = performance.now(); frame = requestAnimationFrame(glide);
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  wrap.addEventListener('click', (e) => { if (!tap && !e.target.closest('.maplibregl-ctrl')) e.stopPropagation(); }, true);
}
