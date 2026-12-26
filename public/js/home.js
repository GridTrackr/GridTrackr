// Landing page: the globe and the list of places. Picking one opens it on the map page.
import { makeMap, countries, esc, small } from '/js/map.js?v=1';

if (countries[location.hash.slice(1).split('-')[0].toUpperCase()] || /^#DK\d$/i.test(location.hash)) location.replace(`/map${location.hash}`); // links from before the map had its own page

const open = (id) => { location.href = `/map#${id}`; };
document.getElementById('places').innerHTML = Object.keys(countries).sort((a, b) => Boolean(countries[a].soon) - Boolean(countries[b].soon) || countries[a].name.localeCompare(countries[b].name))
  .map((id) => `<li><a href="/map#${id}">${esc(countries[id].name)}</a>${countries[id].soon ? '<span>Soon</span>' : ''}</li>`).join('');

const wrap = document.getElementById('globe');
makeMap(wrap, {
  names: false, center: [8, 42], zoom: small() ? 1.1 : 1.9, scrollZoom: false, doubleClickZoom: false, attributionControl: { compact: true },
  target: ({ country }) => ({ country }), pick: (t) => open(t.country),
}).then(({ map }) => {
  wrap.classList.add('ready');
  wrap.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Turn slowly until someone takes hold of it.
  let last = 0, on = true, seen = true;
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; last = 0; }).observe(wrap);
  for (const ev of ['mousedown', 'touchstart', 'keydown']) map.getCanvasContainer().addEventListener(ev, () => { on = false; }, { once: true, passive: true });
  const turn = (now) => {
    if (!on) return;
    if (seen && last) { const c = map.getCenter(); map.jumpTo({ center: [c.lng - (Math.min(100, now - last) / 1000) * 2.5, c.lat] }); }
    last = seen ? now : 0;
    requestAnimationFrame(turn);
  };
  requestAnimationFrame(turn);
}).catch((e) => { console.error(e); wrap.classList.add('nomap'); });
