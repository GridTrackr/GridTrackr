// Map page: click a country for its generation and load, over the period picked at the bottom.
import { cov, countries, EUROPE, zonesOf, zoneName as label, esc, small } from '/js/coverage.js?v=3';
import { makeMap, zoomFor } from '/js/map.js?v=40';
import { power, dominant, colorOf, OTHER, nameFuel, monthOf } from '/js/power.js?v=48';
import { explain, guessed } from '/js/method.js?v=7';
import { makePeriod, bins, total, native, nameOf, hours } from '/js/period.js?v=11';
import { icon } from '/js/icons.js?v=3';
import { capacityOf } from '/js/capacity.js?v=2';

const panel = document.getElementById('panel');
let selected = null; // country id
let zone = null; // what the charts show: a zone id, or the country id for a country total
let split = false; // the switch in the top bar: every country that has zones is shown as those zones
try { split = localStorage.getItem('zones') === 'on'; } catch {}
const zones = document.getElementById('split');
let europe = false; // the other switch: only European countries are on the map
try { europe = localStorage.getItem('europe') === 'on'; } catch {}
const euro = document.getElementById('europe');
let grid = false; // and the last one: the transmission grid over the map
try { grid = localStorage.getItem('grid') === 'on'; } catch {}
const wires = document.getElementById('wires');
const net = () => { wires.setAttribute('aria-checked', grid); view?.grid(grid).catch((e) => { console.error(e); grid = false; wires.setAttribute('aria-checked', false); }); };
const on = (id) => !europe || EUROPE.includes(id);
let view = null; // the map, once it has loaded
const stage = document.getElementById('map');
const home = () => ({ center: [10, 50], zoom: zoomFor(small() ? 62 : 100, stage.clientWidth) });
const mark = () => { zones.setAttribute('aria-checked', split); euro.setAttribute('aria-checked', europe); view?.only(europe ? EUROPE : null); view?.mark(selected && { country: selected, ...(cut(selected) && zone !== selected && { zone }) }); view?.split(Object.keys(countries).filter((id) => on(id) && cut(id))); };
let moved = false; // the map has been moved by hand since it was last set on the country
const frame = (ms) => { if (small() && stage.clientHeight < 60) return; moved = false; view?.frame(apart(selected) ? zone : selected, small() ? Math.min(32, stage.clientHeight * 0.12) : { top: 70, bottom: 130, right: 70, left: 490 }, ms); }; // clear of the panel


/* ---------- panel ---------- */
function openZone(k) { detail(selected, k); history.replaceState(null, '', `#${k}`); }
// The line under each section: the operators its figures come from, and only those.
let cited = { fuels: [], generation: [], load: [] };
const EXTRA = { TenneT: { name: 'TenneT', url: 'https://netztransparenz.tennet.eu/' }, Amprion: { name: 'Amprion', url: 'https://www.amprion.net/' },
  'ENTSO-E': { name: 'ENTSO-E', url: 'https://transparency.entsoe.eu/', licence: 'CC BY 4.0', terms: 'https://creativecommons.org/licenses/by/4.0/' } };
const behind = (section, d) => {
  if (d.from) return [cov.sources[d.from]]; // months from a source of their own
  const all = cited[section].filter((k) => d.source || countries[selected]?.whole || !countries[selected]?.total?.includes(k)).map((k) => cov.sources[k]).filter((x, i, a) => a.findIndex((y) => y.name === x.name) === i); // each operator once; one that gives a country's live total is not in the daily files
  const said = all.filter((x) => d.source?.name.includes(x.name.split(' ')[0])); // where a country has several, the ones behind this very period
  const mine = !said.length ? all : section === 'load' && ['Elhub', 'Statnett'].every((n) => said.some((x) => x.name === n)) ? said.filter((x) => x.name === 'Statnett') : section === 'load' ? said.filter((x) => x.name !== 'Transpower') : said; // Norway's live load is all Statnett's, and Transpower shows no load
  return mine;
};
function sourceLine(section, d, extra = []) {
  const list = [...behind(section, d), ...extra.filter(Boolean).map((k) => EXTRA[k] || k)].filter((s, i, a) => a.findIndex((y) => y.name === s.name) === i);
  return `<p class="src">Source${list.length > 1 ? 's' : ''}: ${list.map((x) => {
    const licence = !x.licence || d.source?.licence?.startsWith('No licence') || x.credit || x.licence === 'No licence stated' ? '' : x.terms ? ` (<a href="${esc(x.terms)}" target="_blank" rel="noopener license">${esc(x.licence)}</a>)` : ` (${esc(x.licence)})`;
    return `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>${licence}`;
  }).join(', ')}</p>`;
}
function detail(id, z) {
  const zs = zonesOf(id);
  const many = zs.length > 1;
  if (apart(id) && !zs.includes(z)) z = zs[0];
  const byZone = many && zs.includes(z);
  zone = many ? (byZone ? z : id) : zs[0];
  const total = many && !byZone;
  const rows = (total ? (cov.zones[id] ? [id] : zs) : [zone]).flatMap((k) => cov.zones[k].data), keys = (pick) => [...new Set([...((total && countries[id].total) || []), ...rows.filter(pick).map((r) => r[2])])];
  cited = { fuels: keys((r) => r[0] !== 'Load'), generation: keys((r) => r[0] !== 'Load'), load: keys((r) => !r[0].startsWith('Generation')) };
  if (byZone && !apart(id)) split = true; // a link straight to a zone
  const tabs = !cut(id) || !many ? '' : zs.length > 5
    ? `<select class="zsel" id="zsel" aria-label="Zone">${apart(id) ? '' : `<option value="${id}">All zones</option>`}${[...zs].sort((a, b) => cov.zones[a].name.localeCompare(cov.zones[b].name)).map((k) => `<option value="${k}"${k === zone ? ' selected' : ''}>${esc(cov.zones[k].name)}${cov.zones[k].op ? ` (${esc(cov.zones[k].op)})` : ''}</option>`).join('')}</select>`
    : `<div class="seg" role="group" aria-label="Zone"><button data-zone="${id}" aria-pressed="${total}">All</button>${zs.map((k) => `<button data-zone="${k}" aria-pressed="${k === zone}" title="${esc(cov.zones[k].name)}">${esc(label(k))}</button>`).join('')}</div>`;
  panel.innerHTML = `
    <h1>${esc(byZone ? label(z) : countries[id].name)}</h1>
    ${tabs}
    <div class="live" id="live"><div class="wait">Loading</div></div>
    <p class="fine">${[...new Set([...cited.generation, ...cited.load].map((k) => cov.sources[k].credit).filter(Boolean))].map((x) => `${esc(x)}.`).join(' ')}</p>`;
  panel.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => openZone(b.dataset.zone)));
  document.getElementById('zsel')?.addEventListener('change', (e) => { openZone(e.target.value); if (apart(selected)) frame(); });
  mark();
  colour();
  draw();
}
zones.addEventListener('click', () => {
  split = !split;
  try { localStorage.setItem('zones', split ? 'on' : 'off'); } catch {}
  if (selected && multi(selected) && !apart(selected)) openZone(selected); else { mark(); colour(); }
});
euro.addEventListener('click', () => {
  europe = !europe;
  try { localStorage.setItem('europe', europe ? 'on' : 'off'); } catch {}
  if (selected && !on(selected)) { select(null); return; }
  mark(); colour();
  if (europe && !selected) view?.map.flyTo({ ...home(), duration: 900 });
});
wires.addEventListener('click', () => {
  grid = !grid;
  try { localStorage.setItem('grid', grid ? 'on' : 'off'); } catch {}
  net();
});
let gliding = 0; // counts the moves of the phone's handle, so that a new one stops the last
const useful = (v) => v >= 14 && v <= 50; // percent of the screen: the map and the box can both be seen
// A country always opens with its box in sight: the map gets the size chosen last if that leaves room, or else its usual one.
function room() {
  let v = 0;
  try { v = parseFloat(localStorage.getItem('map')); } catch {}
  gliding++;
  stage.style.setProperty('--map', `${useful(v) ? v : 30}dvh`);
  document.body.classList.remove('full');
}
function select(id, z) {
  room();
  selected = countries[id] ? id : null;
  if (selected && !on(selected)) europe = false; // a link straight to a country elsewhere
  document.body.classList.toggle('open', Boolean(selected));
  view?.map.resize();
  if (selected) { detail(selected, z); frame(); }
  else { zone = null; panel.innerHTML = ''; mark(); colour(); view?.map.flyTo({ ...home(), duration: 900 }); }
  history.replaceState(null, '', selected ? `#${z || selected}` : location.pathname);
  panel.scrollTop = 0;
  if (!selected || small()) scrollTo(0, 0);
}

/* ---------- period and colours ---------- */
const multi = (id) => zonesOf(id).length > 1;
const apart = (id) => Boolean(countries[id]?.apart); // always shown by zone, because its zones cannot be added up
const cut = (id) => apart(id) || (split && multi(id));
const bare = (k) => cov.zones[k]?.data.length === 0; // on the map without any figures
const now = makePeriod(document.getElementById('dock'), (s) => { span = s; colour(); draw(); });
let span = now();
const NEUTRAL = '#cfd5d8';
let round = 0;
// Each country in the colour of its largest source over the period; or each zone in its own when zones are switched on.
function colour() {
  if (!view) return;
  const mine = ++round;
  const paint = (target, id, total) => bare(id) || power(id, total, span).then((d) => dominant(d, span.kind === 'live'), () => null).then((top) => {
    if (mine !== round) return;
    if (!top && total) { for (const z of zonesOf(id)) paint({ country: id, zone: z }, z, false); return; } // no total without every zone: show the ones there are
    view.paint(target, top?.color || NEUTRAL);
  });
  for (const id of Object.keys(countries)) {
    if (countries[id].soon || !on(id)) continue;
    if (cut(id)) for (const z of zonesOf(id)) paint({ country: id, zone: z }, z, false);
    else paint({ country: id }, multi(id) ? id : zonesOf(id)[0], multi(id));
  }
}

/* ---------- generation and load ---------- */
const RES = { PT3M: '3 min', PT5M: '5 min', PT10M: '10 min', PT15M: '15 min', PT30M: '30 min', PT1H: 'Hourly' };
// Every time on the page is in the visitor's own time zone.
// How long ago a reading ended.
const ago = (ms) => { const m = Math.max(1, Math.round((Date.now() - ms) / 60e3)); return m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const fmtTime = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
const KIND = { d: 'day', w: 'week', m: 'month', q: 'quarter', y: 'year' };
const niceStep = (max) => { const p = 10 ** Math.floor(Math.log10(max / 3)); return [1, 2, 5, 10].map((k) => k * p).find((v) => max / v <= 4.5); };
// Where the time labels go: hours, days, weeks, months or years, always on the visitor's own midnight.
function ticks(t0, t1) {
  const day = 86400e3, len = t1 - t0, d = new Date(t0), out = [];
  const [y, m, dd] = [d.getFullYear(), d.getMonth(), d.getDate()];
  const every = (make, opts) => { for (let k = 0; k < 400; k++) { const at = make(k); if (+at > t1) break; if (+at >= t0) out.push([+at, at.toLocaleString('en-GB', typeof opts === 'function' ? opts(at) : opts)]); } return out; };
  const date = { day: 'numeric', month: 'short' };
  if (len <= 1.6 * day) return every((k) => new Date(y, m, dd, k * (len > day / 2 ? 6 : 2)), (at) => (at.getHours() ? { hour: '2-digit', minute: '2-digit' } : date));
  if (len <= 4 * day) return every((k) => new Date(y, m, dd + k), date);
  if (len <= 10 * day) return every((k) => new Date(y, m, dd + k), { weekday: 'short' });
  if (len <= 70 * day) return every((k) => new Date(y, m, dd + k * 7), date);
  if (len <= 800 * day) return every((k) => new Date(y, m + k * 2, 1), { month: 'short' });
  const n = [1, 2, 5, 10, 20].find((v) => len / (365 * day * v) <= 8) || 50, from = n > 2 ? Math.ceil(y / n) * n : y;
  return every((k) => new Date(from + k * n, 0, 1), { year: 'numeric' });
}
const MANY = 62; // up to this many totals are drawn as bars, more as a line
// A line must not dive at its ends only because the first or last month has just a few days in it.
function trim(b) {
  if (!b.sums || b.t.length <= MANY) return b;
  const part = (i) => b.sums[i].hours < ((b.end[i] - b.t[i]) / 3600e3) * 0.9;
  const a = part(0) ? 1 : 0, z = b.t.length - (part(b.t.length - 1) ? 1 : 0), cut = (v) => v.slice(a, z);
  return { ...b, t: cut(b.t), end: cut(b.end), sums: cut(b.sums), cols: b.cols.map(cut) };
}
// Every place has the same boxes; where the source has nothing, they say so.
const LACK = 'Data missing';
const LOAD = () => countries[zone]?.use || 'Load'; // Burkina Faso and Senegal publish sales
const lackFigure = (name, why = LACK) => `<div><span>${name}</span><b class="lack">${why}</b></div>`;
const lackFuels = (why = LACK) => `<section><table class="grid"><thead><tr><th>Generation by fuel</th></tr></thead><tbody><tr><td class="q">${why}</td></tr></tbody></table></section>`;
const lackChart = (name, why = LACK) => `<section><div class="tools"><h2>${name}</h2></div><div class="wait">${why}</div></section>`;
// Installed capacity: a ring with the total in the middle, so that it does not look like generation. It is there for every place, whatever the period.
let caps = null;
const capsRead = fetch('/data/capacity.json').then((r) => r.json()).then((f) => { caps = f; }, () => {});
const blend = (a, b) => `color-mix(in srgb, ${colorOf(a)}, ${colorOf(b)})`;
const capColor = (f) => ({ gas_or_oil: blend('gas', 'oil'), coal_or_gas: blend('coal', 'gas'), tidal: blend('hydro', 'wind'), peat: blend('lignite', 'other'), unsplit: '#bdbdbd' })[f] || colorOf(f);
const inGW = (mw) => (mw / 1000).toLocaleString('en-US', { maximumFractionDigits: mw >= 1e5 ? 0 : mw >= 1e4 ? 1 : mw >= 10 ? 2 : 3, minimumFractionDigits: mw >= 1e5 ? 0 : mw >= 1e4 ? 1 : 2 });
function capacity(id) {
  if (!caps) return '';
  const c = capacityOf(caps, id), top = (date) => `<section class="cap"><div class="tools"><h2>Installed capacity by source</h2>${date}</div>`;
  if (!c) return `${top('')}<div class="wait">${LACK}</div></section>`;
  const R = 50, C = 2 * Math.PI * R, all = Object.entries(c.mw), only = all.length === 1, s = c.source, pct = (v) => { const p = (v / c.total) * 100; return `${p < 0.5 ? '&lt;1' : Math.round(p)}%`; };
  let at = 0;
  const arcs = all.map(([f, v]) => {
    const len = (v / c.total) * C, seen = only ? C : Math.max(0.5, len - 1.2), arc = `<circle cx="60" cy="60" r="${R}" data-cap="${f}" style="stroke:${capColor(f)}" stroke-dasharray="${seen.toFixed(2)} ${(C - seen).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}"/>`;
    at += len;
    return arc;
  }).join('');
  const licence = s.licence === 'No licence stated' ? '' : s.terms ? ` (<a href="${esc(s.terms)}" target="_blank" rel="noopener license">${esc(s.licence)}</a>)` : ` (${esc(s.licence)})`;
  return `${top(`<span class="q">As of ${esc(c.date)}</span>`)}
    <div class="ringbox"><div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${arcs}</g></svg><p><b>${inGW(c.total)}</b>GW</p></div>
    <table>${all.map(([f, v]) => `<tr data-cap="${f}"><td><i style="background:${capColor(f)}"></i>${esc(only ? 'Not split by fuel' : c.fuels[f])}</td><td>${inGW(v)}</td><td class="q">${pct(v)}</td></tr>`).join('')}</table></div>
    <p class="src">${c.note && c.note !== 'Not split by fuel' ? `${esc(c.note.replace('Not split by fuel. ', ''))}. ` : ''}Source: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>${licence}</p></section>`;
}
// Pointing at a fuel, in the ring or in the list, puts its figure in the middle; anywhere else brings back the total.
function pointAt(f) {
  const cap = panel.querySelector('.cap'), c = cap?.querySelector('.ring') && capacityOf(caps, zone);
  if (!c || (cap.dataset.on || '') === f) return;
  cap.dataset.on = f;
  cap.querySelectorAll('[data-cap]').forEach((e) => e.classList.toggle('off', !!f && e.dataset.cap !== f));
  cap.querySelector('.ring b').textContent = inGW(f ? c.mw[f] : c.total);
}
panel.addEventListener('pointerover', (e) => pointAt(e.target.closest?.('[data-cap]')?.dataset.cap || ''));
panel.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') pointAt(''); });
function lackAll(box, shows, why = LACK) {
  box.classList.remove('busy');
  box.dataset.shows = shows;
  box.innerHTML = `<section><div class="now" id="now">${lackFigure('Generation', why)}${lackFigure(LOAD(), why)}</div></section>${lackFuels(why)}${lackChart('Generation', why)}${lackChart(LOAD(), why)}${capacity(zone)}`;
}
// Q1 to Q4, each under the middle of its bar; the year stands with the first one and with every Q1.
// Under bars every label names a whole bar: its day, month, quarter or year. Over several years the first bar of each year has its label.
function barTicks(b, mid) {
  const at = b.t.map((t) => new Date(t)), n = at.length, year = (i) => at[i].getFullYear(), fresh = (i) => !i || year(i) !== year(i - 1), say = (i, o) => at[i].toLocaleDateString('en-GB', o);
  const years = b.step === 'y' || (b.step === 'm' && n > 18) || (b.step === 'q' && n > 8), several = year(0) !== year(n - 1);
  return mid.map((x, i) => {
    if (years) return fresh(i) && [x, `${year(i)}`, year(i)];
    if (b.step === 'q') return [x, `Q${at[i].getMonth() / 3 + 1}${fresh(i) ? ` ${year(i)}` : ''}`, i];
    if (b.step === 'm') return [x, several && fresh(i) && i ? `${year(i)}` : say(i, { month: 'short' }), at[i].getMonth()];
    return [x, say(i, b.step === 'd' && n <= 10 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }), i];
  }).filter(Boolean);
}
// As many labels as there is room for: every one, every second, and so on.
function fit(marks, x) {
  for (const k of [1, 2, 3, 4, 5, 6, 7, 10, 12, 14, 20, 24, 30, 50]) {
    const kept = marks.filter(([, , at], i) => (at ?? i) % k === 0);
    if (kept.every(([at, s], i) => !i || x(at) - x(kept[i - 1][0]) > (s.length + kept[i - 1][1].length) * 3.2 + 8)) return kept;
  }
  return marks.slice(0, 1);
}
let opened = ''; // the estimate whose method is open, as place and fuel
async function draw(tries = 3) { // tries: how often it may ask again by itself
  const box = document.getElementById('live'), id = zone, asked = span;
  let mine = asked;
  if (!box || !id) return;
  await capsRead;
  if (zone !== id || span !== asked || !box.isConnected) return;
  if (bare(id)) { lackAll(box, `${id} ${mine.kind}`); return; }
  box.classList.add('busy');
  const old = () => zone !== id || span !== asked || !box.isConnected;
  let d;
  try { d = await power(id, id === selected && multi(id), mine); } catch (e) {
    if (old()) return;
    box.classList.remove('busy');
    if (mine.kind === 'live' && box.dataset.shows === `${id} live`) return; // keep a chart that is already up
    const total = id === selected && multi(id);
    const none = (x) => /answered 404|No live power data/.test(x.message); // a total also needs a look at one zone: it may only be some of them that lack the period
    if (none(e) && (!total || await power(zonesOf(id)[0], false, mine).then(() => false, none))) { if (!old()) lackAll(box, `${id} ${mine.kind}`, e.only || LACK); return; }
    const busy = ['day', 'week'].includes(mine.kind) && tries > 0 && !/key|set up|answered 404/i.test(e.message); // the source is slow or limits us: ask again by itself
    if (busy) setTimeout(() => { if (!old()) draw(tries - 1); }, 15e3);
    box.innerHTML = `<div class="wait">${busy ? 'The source is slow to answer. Trying again.' : total && !/key|set up/i.test(e.message) ? 'Not every zone has data for this period, so there is no total. Turn on Zones and pick one.' : /answered 404/.test(e.message) ? 'No data for this period yet.' : /key|set up/i.test(e.message) ? 'Data for this market is being connected.' : 'The source did not answer just now. Try again in a minute.'}</div>${capacity(id)}`;
    return;
  }
  if (old()) return;
  if (d.refreshing && tries > 0) setTimeout(() => { if (!old()) draw(tries - 1); }, 10e3);
  box.classList.remove('busy');
  box.dataset.shows = `${id} ${mine.kind}`;
  const own = [d.resolution, d.load?.resolution].map(native).reduce((a, b) => (b < a ? b : a)), both = !!d.finer; // the menu offers what this data has
  mine = { ...asked, ...d.span, step: now.step(own, both) };
  if (both && mine.step === 'm') d = { ...d, ...d.finer }; // the months, which have no fuels
  const fuels = Object.keys(d.series), was = Object.keys(d.measured || {}), columns = [...fuels.map((f) => d.series[f]), ...was.map((f) => d.measured[f])]; // was: the published figures behind the estimates
  const Gall = trim(bins(d.t, columns, d.resolution, mine.step)), G0 = { ...Gall, cols: Gall.cols.slice(0, fuels.length) }, M0 = Gall.cols.slice(fuels.length);
  const n = G0.t.length;
  const called = (f, est) => (f === 'total' && fuels.length > 1 ? 'Not split by fuel' : nameFuel(id, f, est)); // months or quarters without a split beside those that have one
  if (!n) { lackAll(box, `${id} ${mine.kind}`); return; }
  const keep = d.load ? d.load.mw.map((v, i) => i).filter((i) => d.load.mw[i] != null) : [];
  const L0 = trim(bins(keep.map((i) => d.load.t[i]), [d.load?.mw, d.load?.mw_without_own_use].filter(Boolean).map((v) => keep.map((i) => v[i])), d.load?.resolution || d.resolution, mine.step)), LV = L0.cols[0], LO = L0.cols[1]; // LO: Italy's without what producers use on site
  const hasLoad = LV.length > 0;
  // The forecast of the load, made the day before: over the same time, and the next twelve hours when live.
  const FC = d.load_forecast, F0 = FC && typeof mine.step === 'number' && hasLoad ? bins(FC.t, [FC.mw], FC.resolution, mine.step) : null;
  const long = typeof mine.step !== 'number', bars = long && n <= MANY; // totals per day or longer are bars, unless there are too many
  const mid = (b) => b.t.map((t, i) => (long ? (t + b.end[i]) / 2 : t));
  const T = mid(G0), LT = mid(L0);
  const t0 = mine.from ?? Math.min(G0.t[0], L0.t[0] ?? Infinity), t1 = mine.to ?? (long ? Math.max(G0.end[n - 1], L0.end.at(-1) ?? 0) : Math.max(T[n - 1], LT.at(-1) ?? 0)); // both charts share the time axis
  const until = F0 && !mine.to ? Math.max(t1, Math.min(F0.t.at(-1), Date.now() + 12 * 3600e3)) : t1, inF = F0 ? F0.t.map((t, i) => i).filter((i) => F0.t[i] >= t0 && F0.t[i] <= until && F0.cols[0][i] != null) : [], FT = inF.map((i) => F0.t[i]), FV = inF.map((i) => F0.cols[0][i]);
  const W = Math.max(280, box.clientWidth), P = { l: 34, r: 1, t: 18, b: 20 };
  const x = (ms) => P.l + ((ms - t0) / (until - t0 || 1)) * (W - P.l - P.r);
  const pos = (v) => (v > 0 ? v : 0);
  const stacked = (vals) => { let acc = 0; return vals.map((v) => (acc += pos(v))); };
  const stack = T.map((_, i) => stacked(G0.cols.map((c) => c[i])));
  const maxG = Math.max(...stack.map((r) => r[r.length - 1])) * 1.05 || 1;
  const maxL = hasLoad ? Math.max(...LV, ...FV) : 0, minL = hasLoad ? Math.min(...LV, ...FV, ...(LO || []).filter((v) => v != null)) : 0;
  // One unit for all figures shown together, picked by the largest of them: power at a moment (MW), energy over a period (MWh).
  const scale = (most, energy) => {
    const [name, by] = energy ? ['TWh', 1e6] : ['GW', 1e3], big = most / by; // the same everywhere, so that places and years compare
    const digits = big >= 100 ? 0 : big >= 10 ? 1 : big >= 1 ? 2 : Math.min(5, 2 - Math.floor(Math.log10(big || 1))); // small places need more decimals
    return { name, by, num: (x) => (x == null ? '–' : (x / by).toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/^-(?=[0.]+$)/, '')) };
  };
  const top = Math.max(maxG, maxL), axis = scale(top, long), power1 = scale(top, false);
  if (top / axis.by < 0.1) P.l = 48; // room for labels such as 0.0005
  const within = (px) => Math.min(W - 18, Math.max(P.l + 14, px)); // labels stay inside the chart
  const marks = fit(bars ? barTicks(G0, T) : ticks(t0, until), (at) => within(x(at)));
  // Frame shared by both charts: gridlines, value labels and time labels.
  const frame = (H, lo, hi) => {
    const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    const step = niceStep(hi - lo);
    let g = `<text x="0" y="9" class="ax">${axis.name}</text>`;
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${+(v / axis.by).toFixed(5)}</text>`;
    for (const [at, label] of marks) {
      const tx = x(at);
      if (tx <= W - 8) g += `<text x="${within(tx)}" y="${H - 4}" class="ax" text-anchor="middle">${label}</text>`;
    }
    return { y, g };
  };
  // Where hours are missing nothing is drawn: [first, after last] of each stretch without a gap.
  const runs = (ts) => {
    const wide = Math.max(3 * 3600e3, 4 * Math.min(Infinity, ...ts.slice(1).map((t, i) => t - ts[i]))), at = [0, ...ts.map((t, i) => i).filter((i) => i && ts[i] - ts[i - 1] > wide), ts.length];
    return at.slice(1).map((b, i) => [at[i], b]);
  };
  const pts = (ts, y, f) => ts.map((ms, i) => `${x(ms).toFixed(1)},${y(f(i)).toFixed(1)}`);
  const chart = (H, g, label) => `<div class="plot"><svg viewBox="0 0 ${W} ${H}" class="chart${long ? ' dense' : ''}" role="img" aria-label="${label}">${g}<line class="cursor" y1="${P.t}" y2="${H - P.b}" x1="-10" x2="-10"/></svg><div class="tip" hidden></div></div>`;
  const HG = 200, HL = 140;
  const G = frame(HG, 0, maxG);
  const slot = (b0, i) => { const a = Math.max(P.l, x(b0.t[i])), b = Math.min(W - P.r, x(b0.end[i])), gap = Math.min(4, (b - a) * 0.18), w = Math.min(48, b - a - gap); return [(a + b - w) / 2, w]; };
  if (bars) {
    G0.t.forEach((t, i) => {
      const [left, w] = slot(G0, i);
      fuels.forEach((f, k) => { const lo = k ? stack[i][k - 1] : 0, hi = stack[i][k]; if (hi > lo) G.g += `<rect x="${left.toFixed(1)}" width="${w.toFixed(1)}" y="${G.y(hi).toFixed(1)}" height="${(G.y(lo) - G.y(hi)).toFixed(1)}" style="fill:${colorOf(f)}"/>`; });
    });
  } else for (const run of runs(T)) fuels.forEach((f, k) => { G.g += `<polygon points="${pts(T, G.y, (i) => stack[i][k]).slice(...run).concat(pts(T, G.y, (i) => (k ? stack[i][k - 1] : 0)).slice(...run).reverse()).join(' ')}" style="fill:${colorOf(f)}"/>`; });
  let L = null;
  if (hasLoad) {
    const st = niceStep((bars ? maxL : maxL - minL) || maxL || 1);
    L = frame(HL, bars ? 0 : Math.max(0, Math.floor(minL / st) * st), Math.ceil(maxL / st + 1e-9) * st);
    if (bars) LV.forEach((v, i) => { const [left, w] = slot(L0, i); L.g += `<rect x="${left.toFixed(1)}" width="${w.toFixed(1)}" y="${L.y(v).toFixed(1)}" height="${(L.y(0) - L.y(v)).toFixed(1)}" class="loadbar"/>`; });
    else for (const run of runs(LT)) L.g += `<polyline points="${pts(LT, L.y, (i) => LV[i]).slice(...run).join(' ')}" class="loadline"/>`;
    if (LO && bars) LO.forEach((v, i) => { if (v == null) return; const [left, w] = slot(L0, i); L.g += `<line x1="${left.toFixed(1)}" x2="${(left + w).toFixed(1)}" y1="${L.y(v).toFixed(1)}" y2="${L.y(v).toFixed(1)}" class="ownline"/>`; });
    else if (LO) { const has = LO.map((v, i) => i).filter((i) => LO[i] != null), ts = has.map((i) => LT[i]); for (const run of runs(ts)) L.g += `<polyline points="${pts(ts, L.y, (i) => LO[has[i]]).slice(...run).join(' ')}" class="ownline"/>`; }
    for (const run of runs(FT)) L.g += `<polyline points="${pts(FT, L.y, (i) => FV[i]).slice(...run).join(' ')}" class="aheadline"/>`;
  }
  const near = (ts, ms) => ts.reduce((b, t, j) => (Math.abs(t - ms) < Math.abs(ts[b] - ms) ? j : b), 0);
  // Says so when a total does not cover its whole period: it is still running, or the source has gaps.
  const cover = (s, from, to, res) => {
    const [unit, len] = { d: ['days', 24], m: ['months', 730.5], q: ['quarters', 2191.5] }[native(res)] || [], full = (to - from) / 3600e3;
    if (s.hours > full * 0.985) return '';
    if (to > Date.now()) return unit ? ` · ${s.n} ${s.n === 1 ? unit.slice(0, -1) : unit} so far` : ' · so far';
    return unit ? ` · ${s.n} of ${Math.round(full / len)} ${unit}` : ` · ${Math.floor((s.hours / full) * 100)}% of readings`;
  };
  const when = (b, i, res) => (long ? nameOf(KIND[b.step], new Date(b.t[i])) + cover(b.sums[i], b.t[i], b.end[i], res) : `${fmtTime(b.t[i])}${native(res) > Math.max(mine.step, own) ? ` · ${RES[res]} data` : ''}`); // name the source's step only when it is coarser than the one picked
  // At rest: the newest reading when live, otherwise the total of the whole period.
  const sumA = total(d.t, columns, d.resolution), sumG = { ...sumA, cols: sumA.cols.slice(0, fuels.length) }, sumM = sumA.cols.slice(fuels.length), sumL = hasLoad ? total(d.load.t, [d.load.mw], d.load.resolution) : null;
  // Norway's newest hours are a total only: the table by fuel then stays at the last hour that has the fuels.
  const known = (i) => { const has = (j) => G0.cols.some((c, k) => fuels[k] !== 'total' && c[j] != null); let j = i; while (j > 0 && !has(j)) j--; return has(j) ? j : i; };
  const first = mine.kind === 'live' ? G0.cols.map((c) => c[known(n - 1)]) : sumG.cols;
  const order = fuels.map((f, k) => k).sort((a, b) => (fuels[a] === 'other') - (fuels[b] === 'other') || pos(first[b]) - pos(first[a])); // largest first, "other" last; does not jump about while a finger moves over a chart
  // The rows stay the same for the whole period, also where one has no figure, so that the charts below do not move under the pointer.
  const whole = stacked(sumG.cols).at(-1), rows = order.filter((k) => (fuels[k] === 'total' ? first : sumG.cols)[k] != null && !(fuels[k] === 'other' && pos(sumG.cols[k]) < whole * 0.005));
  const gen = fuels.length > 0; // some places have load only
  const using = document.activeElement?.id === 'step'; // keep the keyboard on the menu when the charts are drawn again
  const key = FT.length || LO ? `<p class="key"><i${bars ? ' class="bar"' : ''}></i>${LO ? 'Total' : 'Actual'}${LO ? `<i class="own${bars ? ' dark' : ''}"></i>Without on-site use` : ''}${FT.length ? '<i class="ahead"></i>Forecast' : ''}</p>` : '';
  box.innerHTML = `
    ${d.stale ? `<div class="stale">The source isn't answering right now. Showing the last data received, fetched ${fmtTime(Date.parse(d.fetched))}.</div>` : ''}
    <section><div class="now" id="now"></div><div class="when" id="when"></div><div class="how" id="lhow"></div></section>
    ${gen ? `<section><table class="grid mix"><thead><tr><th colspan="2">Generation by fuel<span id="wf"></span></th><th id="unit"></th><th>Share</th></tr></thead><tbody></tbody></table>
    ${sourceLine('fuels', d, [...(d.also || []), d.estBy, ...(d.est_sources || [])])}</section>
    <section><div class="tools"><h2>Generation</h2><select id="step" aria-label="Time step">${now.menu(own, both)}</select></div>${chart(HG, G.g, 'Generation by fuel, stacked')}${sourceLine('generation', d, [...(d.also || []), ...(d.est ? d.est_sources || [d.estBy] : [])])}</section>` : lackFuels(d.why) + lackChart('Generation', d.why)}
    ${L ? `<section>${gen ? `<div class="tools"><h2>${LOAD()}</h2>${key}</div>` : `<div class="tools"><h2>${LOAD()}</h2><select id="step" aria-label="Time step">${now.menu(own, both)}</select></div>`}${chart(HL, L.g, LOAD())}${sourceLine('load', d, [FT.length && 'ENTSO-E'])}</section>` : lackChart(LOAD())}
    ${capacity(id)}`;
  const isEst = (f, from, to) => !!d.est?.includes(f) && guessed(d.est_method, f, from, to), loadEst = (from, to) => !!d.load?.est && guessed([d.load.est_method], 'load', from, to);
  const put = (vals, load, whenG, whenL, energy, mix = vals, whenF = '', base = sumM, from = -Infinity, to = Infinity, lf = from, lt = to) => { // base: what was published for the time from-to; lf-lt: the load's own time
    const tot = stacked(vals).at(-1) || 0, u = energy ? scale(Math.max(tot, load || 0), true) : power1, same = !L || whenG === whenL;
    const estL = loadEst(lf, lt), openL = estL && opened === `${id} LOAD`;
    const figure = (name, v, when, est) => `<div><span>${name}</span><b>${est ? `<button class="est" data-load aria-expanded="${openL}" aria-label="~${u.num(v)} ${u.name}, how this is estimated">~${u.num(v)}</button>` : u.num(v)}<small>${u.name}</small></b>${same ? '' : `<div class="when">${when}</div>`}</div>`;
    box.querySelector('#now').innerHTML = (gen ? figure('Generation', tot, whenG) : lackFigure('Generation', d.why)) + (L ? figure(LOAD(), load, whenL, estL) : lackFigure(LOAD()));
    box.querySelector('#lhow').innerHTML = openL ? explain({ d: { t: d.load.t, est_method: [{ fuels: ['load'], ...d.load.est_method }] }, f: 'load', v: load, base: {}, from: lf, to: lt, u, energy, name: LOAD(), by: behind('load', d), month: monthOf(d) }) : '';
    box.querySelector('#when').textContent = same ? whenG : '';
    if (!gen) return;
    box.querySelector('#unit').textContent = u.name;
    box.querySelector('#wf').textContent = whenF && `, ${whenF.split(' · ')[0]}`;
    const most = Math.max(...mix.map(pos)) || 1, all = stacked(mix).at(-1);
    const row = (f, v, tip, est) => {
      const share = all ? (pos(v) / all) * 100 : 0;
      return `<tr${tip ? ` title="${esc(tip)}"` : ''}${est ? ` data-est="${f}"` : ''}><td style="--c:${colorOf(f)}">${icon(f)}${esc(called(f, est))}</td><td class="len"><i style="width:${((pos(v) / most) * 100).toFixed(1)}%;background:${colorOf(f)}"></i></td><td>${est && v != null ? `<button class="est" aria-expanded="${opened === `${id} ${f}`}" aria-label="~${u.num(v)} ${u.name}, how this is estimated">~${u.num(v)}</button>` : u.num(v)}</td><td class="q">${v == null ? '' : `${share > 0 && share < 0.5 ? '&lt;1' : Math.round(share)}%`}</td></tr>`;
    };
    box.querySelector('.mix tbody').innerHTML = rows.map((k) => {
      const f = fuels[k], est = mix[k] != null && isEst(f, from, to);
      return row(f, mix[k], est ? 'How this is estimated' : f === 'other' ? OTHER[selected] : '', est) + (est && opened === `${id} ${f}` && mix[k] != null ? `<tr class="how"><td colspan="4">${explain({ d, f, v: mix[k], base: Object.fromEntries(was.map((k, i) => [k, base[i]])), from, to, u, energy, name: called(f, true), by: behind('generation', d), month: monthOf(d) })}</td></tr>` : '');
    }).join('');
  };
  // The box beside the finger or mouse: the fuel pointed at with its amount, the total above the colours, and the load on the second chart.
  const tips = [...box.querySelectorAll('.tip')], hide = () => tips.forEach((t) => { t.hidden = true; });
  // Which fuel lies under a point on the first chart, or -1 above them all. Between two readings the areas run straight from one to the other.
  const under = (px, py, i) => {
    let s = stack[i];
    if (!bars) {
      const k = Math.max(0, Math.min(n - 2, T.findLastIndex((t) => x(t) <= px))), part = Math.max(0, Math.min(1, (px - x(T[k])) / (x(T[k + 1]) - x(T[k]))));
      if (n > 1) s = stack[k].map((v, f) => v + (stack[k + 1][f] - v) * part);
    }
    return s.findIndex((v, f) => v > (f ? s[f - 1] : 0) && py >= G.y(v));
  };
  const ahead = (ms) => { const k = FT.length ? near(FT, ms) : -1; return k >= 0 && Math.abs(FT[k] - ms) < F0.end[inF[k]] - FT[k] ? k : -1; }; // the forecast for a moment, if there is one
  const tell = (c, i, j, px, py, touch) => {
    const u = scale(top, long), f = c ? -1 : under(px, py, i), tip = tips[gen ? c : 0];
    const [label, v] = c ? [LOAD(), LV[j]] : f < 0 ? ['Generation', stack[i].at(-1)] : [esc(called(fuels[f], isEst(fuels[f], G0.t[i], G0.end[i]))), G0.cols[f][i]];
    hide();
    tip.innerHTML = `<p>${c ? when(L0, j, d.load.resolution) : when(G0, i, d.resolution)}</p><div>${f < 0 ? '' : `<i style="background:${colorOf(fuels[f])}"></i>`}<span>${label}</span><b>${(c ? loadEst(L0.t[j], L0.end[j]) : f >= 0 && isEst(fuels[f], G0.t[i], G0.end[i])) ? '~' : ''}${u.num(v)} ${u.name}</b></div>${c && LO?.[j] != null ? `<div><span>Without on-site use</span><b>${u.num(LO[j])} ${u.name}</b></div>` : ''}${c ? forecast(ahead(LT[j]), u) : ''}`;
    show(tip, c ? x(LT[j]) : x(T[i]), py, touch);
  };
  const forecast = (k, u) => (k < 0 ? '' : `<div><span>Forecast</span><b>${u.num(FV[k])} ${u.name}</b></div>`);
  const show = (tip, px, py, touch) => {
    tip.hidden = false;
    const wide = tip.parentNode.clientWidth, by = wide / W, at0 = px * by, w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(0, at0 + 12 + w <= wide ? at0 + 12 : at0 - 12 - w)}px`;
    tip.style.top = `${touch ? 0 : Math.max(0, Math.min(tip.parentNode.clientHeight - h, py * by - h / 2))}px`; // on a touch screen out of the finger's way
  };
  const at = (i, j, live) => { const age = (b, k) => (live && b.end[k] ? ` · ${ago(b.end[k])}` : ''), f = known(i), col = (x) => G0.cols.map((c) => c[x]); put(col(i), LV[j], when(G0, i, d.resolution) + age(G0, i), L && when(L0, j, d.load.resolution) + age(L0, j), long, col(f), f === i ? '' : live ? ago(G0.end[f]) : when(G0, f, d.resolution), M0.map((c) => c[f]), G0.t[f], G0.end[f], L0.t[j], L0.end[j]); };
  if (sumL) { const got = total(keep.map((i) => d.load.t[i]), [], d.load.resolution); sumL.hours = got.hours; sumL.n = got.n; }
  const name = (s, t, res) => `Total ${mine.name ? `for ${mine.name}` : `since ${new Date(t[0]).getFullYear()}`}${cover(s, mine.from ?? t[0], mine.to ?? t.at(-1) + (typeof native(res) === 'string' ? hours(t.at(-1), native(res)) : 0) * 3600e3, res)}`;
  const menu = box.querySelector('#step');
  menu.addEventListener('change', () => now.pick(menu.value, both));
  const charts = [...box.querySelectorAll('.chart')], curs = charts.map((c) => c.querySelector('.cursor'));
  const line = (px) => curs.forEach((c) => { c.setAttribute('x1', px); c.setAttribute('x2', px); });
  box.querySelector('.mix tbody')?.addEventListener('click', (e) => { // an estimate shows how it was made, and hides it again
    const f = e.target.closest('[data-est]')?.dataset.est;
    if (!f) return;
    opened = opened === `${id} ${f}` ? '' : `${id} ${f}`;
    rest();
    box.querySelector(`[data-est="${f}"] .est`)?.focus({ preventScroll: true });
  });
  box.querySelector('#now').addEventListener('click', (e) => { if (!e.target.closest('[data-load]')) return; opened = opened === `${id} LOAD` ? '' : `${id} LOAD`; rest(); box.querySelector('[data-load]')?.focus({ preventScroll: true }); });
  const rest = () => { line(-10); hide(); if (mine.kind === 'live') at(n - 1, LV.length - 1, true); else put(sumG.cols, sumL?.cols[0], name(sumG, d.t, d.resolution), sumL && name(sumL, d.load.t, d.load.resolution), true); };
  rest();
  const head = box.querySelector('#now').parentNode;
  head.style.minHeight = `${head.offsetHeight}px`; // a shorter date must not pull the charts up either
  if (using) menu.focus({ preventScroll: true }); // only once the table is filled, or the page would be too short for a moment and jump
  charts.forEach((ch, k) => { // pointing at either chart reads both at the same moment
    const c = gen ? k : 1; // 0 is generation, 1 is load
    const read = (e) => {
      const { x: px, y: py } = new DOMPoint(e.clientX, e.clientY).matrixTransform(ch.getScreenCTM().inverse());
      const ms = t0 + ((px - P.l) / (W - P.l - P.r)) * (until - t0), k = c && ms > LT.at(-1) + mine.step * 60e3 ? ahead(ms) : -1;
      if (k >= 0) { // hours that are still to come
        rest(); hide(); line(x(FT[k]));
        tips[gen ? 1 : 0].innerHTML = `<p>${fmtTime(FT[k])}</p>${forecast(k, scale(top, long))}`;
        show(tips[gen ? 1 : 0], x(FT[k]), py, e.pointerType === 'touch');
        return;
      }
      const i = near(T, ms);
      const j = L ? near(LT, T[i]) : null;
      line(x(T[i])); at(i, j); tell(c, i, j, px, py, e.pointerType === 'touch');
    };
    ch.addEventListener('pointermove', read);
    ch.addEventListener('pointerdown', read);
    ch.addEventListener('pointerleave', rest);
  });
}

/* ---------- on a phone: the handle between the map and the panel ---------- */
const grip = document.getElementById('grip');
const most = () => Math.round((1 - (56 + grip.offsetHeight + document.getElementById('dock').offsetHeight) / innerHeight) * 100);
function share(v) { // the map's part of the screen's height, in percent; at 0 the panel has the whole screen
  v = Math.max(0, Math.min(most(), v));
  stage.style.setProperty('--map', `${v.toFixed(1)}dvh`);
  grip.setAttribute('aria-valuenow', Math.round(v));
  document.body.classList.toggle('full', v === 0);
  view?.map.resize();
  view?.map.redraw(); // at once, or the map blinks while the handle moves
  return v;
}
const part = () => (stage.offsetHeight / innerHeight) * 100;
function settle(v) { // where the handle comes to rest: at the top, or with a map of a useful size
  v = v < 10 ? 0 : Math.max(14, v);
  const from = part(), t0 = performance.now(), mine = ++gliding;
  const step = () => {
    if (mine !== gliding) return; // the handle has been taken again
    const k = Math.min(1, (performance.now() - t0) / 180);
    share(k < 1 ? from + (v - from) * (1 - (1 - k) ** 3) : v);
    if (k < 1) requestAnimationFrame(step); else { gliding++; if (!moved) frame(300); }
  };
  step();
  setTimeout(step, 260); // it always arrives, also when the browser skips frames
  if (useful(v)) try { localStorage.setItem('map', v.toFixed(1)); } catch {}
}
grip.addEventListener('pointerdown', (e) => {
  if (e.button) return;
  gliding++;
  if (document.body.classList.contains('full')) scrollTo(0, 0); // the map comes back above the figures
  const from = stage.offsetHeight - e.clientY;
  let v = null, last = { y: e.clientY, at: e.timeStamp }, speed = 0; // pixels per millisecond, down is positive
  grip.setPointerCapture(e.pointerId);
  grip.classList.add('held');
  const move = (m) => {
    if (m.timeStamp > last.at) speed = 0.6 * ((m.clientY - last.y) / (m.timeStamp - last.at)) + 0.4 * speed;
    last = { y: m.clientY, at: m.timeStamp };
    v = share(((from + m.clientY) / innerHeight) * 100);
  };
  const end = (u) => {
    grip.removeEventListener('pointermove', move);
    grip.classList.remove('held');
    if (v === null) return;
    const flick = u.timeStamp - last.at < 80 ? speed : 0; // a quick swipe carries on by itself
    settle(flick < -0.7 ? 0 : flick > 0.7 ? Math.max(v, 30) : v);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('lostpointercapture', end, { once: true });
});
grip.addEventListener('keydown', (e) => {
  const by = { ArrowUp: -5, ArrowDown: 5 }[e.key];
  if (by) { e.preventDefault(); settle(by > 0 && !part() ? 14 : part() + by); }
});

/* ---------- start ---------- */
function fromHash() {
  const h = location.hash.slice(1).toUpperCase();
  if (cov.zones[h] && !countries[h]?.whole) select(Object.keys(countries).find((c) => zonesOf(c).includes(h)), h);
  else select(h);
}
window.addEventListener('hashchange', fromHash);
if (location.hash) fromHash();
const wrap = document.getElementById('map');
makeMap(wrap, {
  names: true, ...home(), info: 'top-right', // the bar has the bottom
  // A click opens the country, or the zone when zones are switched on.
  target: ({ country, zone: z }) => (cut(country) && zonesOf(country).includes(z) ? { country, zone: z } : { country }),
  // A click beside the open country closes it. On a phone that also goes for its neighbours: the whole map comes back first.
  pick: (t) => {
    if (!t || (small() && selected && t.country !== selected)) { if (selected) select(null); }
    else if (t.country !== selected) select(t.country, t.zone);
    else if (t.zone) openZone(t.zone);
  },
}).then((v) => { view = v; v.map.on('movestart', (m) => { if (m.originalEvent) moved = true; }); mark(); net(); colour(); if (selected) frame(0); })
  .catch((e) => { console.error(e); wrap.classList.add('nomap'); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) select(null); });
setInterval(() => { // new readings every five minutes
  if (document.hidden || document.querySelector('.chart:hover') || (span.to && span.to < Date.now())) return;
  colour(); draw();
}, 300e3);
