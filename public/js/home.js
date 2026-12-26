// Landing page: the grid, the globe and the list of places. Picking a place opens it on the map page.
import { countries, zonesOf, esc } from '/js/coverage.js';
import { makeGlobe } from '/js/globe.js?v=1';
import { power, dominant } from '/js/power.js?v=1';
import { makeGrid } from '/js/grid.js?v=1';

if (countries[location.hash.slice(1).split('-')[0].toUpperCase()] || /^#DK\d$/i.test(location.hash)) location.replace(`/map${location.hash}`); // links from before the map had its own page

makeGrid(document.querySelector('.hero'));
document.getElementById('places').innerHTML = Object.keys(countries).sort((a, b) => Boolean(countries[a].soon) - Boolean(countries[b].soon) || countries[a].name.localeCompare(countries[b].name))
  .map((id) => `<li><a href="/map#${id}">${esc(countries[id].name)}</a>${countries[id].soon ? '<span>Soon</span>' : ''}</li>`).join('');

const wrap = document.getElementById('globe');
makeGlobe(wrap, { lng: 8, lat: 44, pick: (id) => { location.href = `/map#${id}`; } }).then((globe) => {
  wrap.classList.add('ready');
  // Each country in the colour of its largest power source over the last 48 hours.
  for (const id of Object.keys(countries)) {
    if (countries[id].soon) continue;
    const zs = zonesOf(id);
    const live = { kind: 'live' };
    power(zs.length > 1 ? id : zs[0], zs.length > 1, live).catch(() => power(zs[0], false, live)).then(dominant).then((top) => top && globe.paint(id, top.color, `${top.name} ${top.share}%`)).catch(() => {});
  }
}).catch(console.error);
