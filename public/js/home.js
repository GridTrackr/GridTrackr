// Landing page: the grid, the globe (the same one as on the map page) and the list of places. Picking a place opens it on the map page.
import { countries, zonesOf, esc } from '/js/coverage.js';
import { makeMap, globeZoom } from '/js/map.js?v=5';
import { power, dominant } from '/js/power.js?v=2';
import { makeGrid } from '/js/grid.js?v=2';

if (countries[location.hash.slice(1).split('-')[0].toUpperCase()] || /^#DK\d$/i.test(location.hash)) location.replace(`/map${location.hash}`); // links from before the map had its own page

makeGrid(document.querySelector('.hero'));
document.getElementById('places').innerHTML = Object.keys(countries).sort((a, b) => Boolean(countries[a].soon) - Boolean(countries[b].soon) || countries[a].name.localeCompare(countries[b].name))
  .map((id) => `<li><a href="/map#${id}">${esc(countries[id].name)}</a>${countries[id].soon ? '<span>Soon</span>' : ''}</li>`).join('');

const wrap = document.getElementById('globe');
const radius = () => Math.min(wrap.clientWidth, wrap.clientHeight) * 0.45;
const at = (lng, lat) => ({ center: [lng, lat], zoom: globeZoom(radius(), lat, wrap.clientHeight) }); // the same size on screen at every latitude
makeMap(wrap, {
  names: true, detail: false, ...at(8, 44), minZoom: -2, attributionControl: { compact: true }, scrollZoom: false, doubleClickZoom: false, touchZoomRotate: false, dragPan: false, // spin() turns it; the page itself must keep scrolling
  target: ({ country }) => ({ country }), pick: ({ country }) => { location.href = `/map#${country}`; },
}).then(({ map, paint }) => {
  wrap.classList.add('ready');
  spin(map);
  new ResizeObserver(() => { map.resize(); const c = map.getCenter(); map.jumpTo(at(c.lng, c.lat)); }).observe(wrap);
  // Each country in the colour of its largest power source over the last 48 hours.
  for (const id of Object.keys(countries)) {
    if (countries[id].soon) continue;
    const zs = zonesOf(id), live = { kind: 'live' };
    power(zs.length > 1 ? id : zs[0], zs.length > 1, live).catch(() => power(zs[0], false, live)).then(dominant).then((top) => top && paint({ country: id }, top.color)).catch(() => {});
  }
}).catch(console.error);

// Drag to turn the globe; let go while moving and it spins on, slowing down by itself.
// On a phone a sideways swipe turns it, and up and down scrolls the page (touch-action in site.css).
function spin(map) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let held = null, vx = 0, vy = 0, last = 0, frame = 0;
  const turn = (dx, dy) => { const c = map.getCenter(); map.jumpTo(at(c.lng - dx, Math.max(-60, Math.min(70, c.lat + dy)))); };
  const glide = (now) => {
    const dt = Math.min(50, now - last), k = Math.exp(-dt / 1100);
    last = now;
    turn(vx * dt, vy * dt);
    vx *= k; vy *= k;
    frame = Math.hypot(vx, vy) > 0.002 ? requestAnimationFrame(glide) : 0;
  };
  wrap.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary || e.target.closest('.maplibregl-ctrl')) return;
    cancelAnimationFrame(frame); frame = 0; vx = vy = 0;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, far: 0 };
  });
  window.addEventListener('pointermove', (e) => {
    if (held?.id !== e.pointerId) return;
    const px = e.clientX - held.x, py = e.clientY - held.y;
    held.far += Math.hypot(px, py);
    const k = (1.25 * 180) / (Math.PI * radius()), dt = Math.max(1, e.timeStamp - held.t); // a little livelier than the hand
    Object.assign(held, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (held.far < 4) return; // still a click
    wrap.classList.add('held');
    const dx = px * k, dy = e.pointerType === 'touch' ? 0 : py * k;
    turn(dx, dy);
    vx = 0.6 * (dx / dt) + 0.4 * vx; vy = 0.6 * (dy / dt) + 0.4 * vy;
  });
  const release = (e) => {
    if (held?.id !== e.pointerId) return;
    const idle = e.timeStamp - held.t > 90; // held still before letting go
    held = null;
    wrap.classList.remove('held');
    if (still || idle || Math.hypot(vx, vy) < 0.002) return;
    const cap = Math.min(1, 0.45 / Math.hypot(vx, vy)); vx *= cap; vy *= cap;
    last = performance.now(); frame = requestAnimationFrame(glide);
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
}
