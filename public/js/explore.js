// Map page: click a country for its generation and load, over the period picked at the bottom.
import { cov, countries, zonesOf, esc, small } from '/js/coverage.js';
import { makeMap } from '/js/map.js?v=4';
import { power, dominant, colorOf, FUELS } from '/js/power.js?v=2';
import { makePeriod, bins, native, nameOf } from '/js/period.js?v=2';

const panel = document.getElementById('panel');
let selected = null; // country id
let zone = null; // what the charts show: a zone id, or the country id for a country total
let split = false; // the open country is shown as its zones, each on its own
let view = null; // the map, once it has loaded
const HOME = { center: [6, 49], zoom: small() ? 2.2 : 3.1 };
const mark = () => { view?.mark(selected && { country: selected, ...(split && zone !== selected && { zone }) }); view?.split(split ? selected : null); };
const frame = (ms) => view?.frame(selected, small() ? 32 : { top: 70, bottom: 130, right: 70, left: 490 }, ms); // clear of the panel

/* ---------- panel ---------- */
function openZone(k) { detail(selected, k); history.replaceState(null, '', `#${k}`); }
function detail(id, z) {
  const zs = zonesOf(id);
  const multi = zs.length > 1;
  const byZone = multi && zs.includes(z);
  zone = multi ? (byZone ? z : id) : zs[0];
  const total = multi && !byZone;
  const srcs = [...new Set((total ? zs : [zone]).flatMap((k) => cov.zones[k].data.map((r) => r[2])))].map((k) => cov.sources[k]);
  const label = (k) => k.replace(/^(US|AU)-/, '');
  if (byZone) split = true; else if (!multi) split = false;
  const toggle = multi ? `<button class="switch" id="split" role="switch" aria-checked="${split}">Show zones<i></i></button>` : '';
  const tabs = !split ? '' : zs.length > 5
    ? `<select class="zsel" id="zsel" aria-label="Zone"><option value="${id}">All zones</option>${[...zs].sort((a, b) => cov.zones[a].name.localeCompare(cov.zones[b].name)).map((k) => `<option value="${k}"${k === zone ? ' selected' : ''}>${esc(cov.zones[k].name)} (${esc(label(k))})</option>`).join('')}</select>`
    : `<div class="seg" role="group" aria-label="Zone"><button data-zone="${id}" aria-pressed="${total}">All</button>${zs.map((k) => `<button data-zone="${k}" aria-pressed="${k === zone}">${esc(cov.zones[k].name)}</button>`).join('')}</div>`;
  panel.innerHTML = `
    <button class="back" id="back">Close</button>
    <div><h1>${esc(countries[id].name)}</h1></div>
    ${toggle}${tabs}
    <div class="live" id="live"><div class="wait">Loading</div></div>
    <p class="fine">${srcs.map((x) => { const by = `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>`; return x.credit ? `Source: ${by}. ${esc(x.credit)}.` : `Source: ${by}, ${x.terms ? `<a href="${esc(x.terms)}" target="_blank" rel="noopener license">${esc(x.licence)}</a>` : esc(x.licence)}.`; }).join(' ')} ${srcs.map((x) => esc(x.caveat || '')).join(' ')}</p>`;
  document.getElementById('back').onclick = () => select(null);
  panel.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => openZone(b.dataset.zone)));
  document.getElementById('zsel')?.addEventListener('change', (e) => openZone(e.target.value));
  document.getElementById('split')?.addEventListener('click', () => { split = !split; openZone(id); document.getElementById('split').focus({ preventScroll: true }); });
  mark();
  colour();
  draw();
}
function select(id, z) {
  if (id !== selected) split = false;
  selected = countries[id] ? id : null;
  document.body.classList.toggle('open', Boolean(selected));
  view?.map.resize();
  if (selected) { detail(selected, z); frame(); }
  else { zone = null; panel.innerHTML = ''; mark(); colour(); view?.map.flyTo({ ...HOME, duration: 900 }); }
  history.replaceState(null, '', selected ? `#${z || selected}` : location.pathname);
  panel.scrollTop = 0;
}

/* ---------- period and colours ---------- */
const multi = (id) => zonesOf(id).length > 1;
const now = makePeriod(document.getElementById('dock'), (s) => { span = s; colour(); draw(); });
let span = now();
const NEUTRAL = '#cfd5d8';
let round = 0;
// Each country in the colour of its largest source over the period; zones get their own once they are being looked at.
function colour() {
  if (!view) return;
  const mine = ++round, seen = new Map();
  const key = document.getElementById('key');
  const paint = (target, id, total) => power(id, total, span).then(dominant, () => null).then((top) => {
    if (mine !== round) return;
    if (!top && total) { for (const z of zonesOf(id)) paint({ country: id, zone: z }, z, false); return; } // no total without every zone: show the ones there are
    view.paint(target, top?.color || NEUTRAL);
    if (top) seen.set(top.name, top.color);
    key.innerHTML = '<li class="title">Main source</li>' + [...seen].sort().map(([n, c]) => `<li><i style="background:${c}"></i>${esc(n)}</li>`).join('');
  });
  for (const id of Object.keys(countries)) {
    if (countries[id].soon) continue;
    if (id === selected && split) for (const z of zonesOf(id)) paint({ country: id, zone: z }, z, false);
    else paint({ country: id }, multi(id) ? id : zonesOf(id)[0], multi(id));
  }
}

/* ---------- generation and load ---------- */
const RES = { PT3M: '3 min', PT5M: '5 min', PT15M: '15 min', PT30M: '30 min', PT1H: 'Hourly' };
// Every time on the page is in the visitor's own time zone.
const fmtTime = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
const KIND = { d: 'day', w: 'week', m: 'month', y: 'year' };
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
  return every((k) => new Date(y + k * (len > 3000 * day ? 2 : 1), 0, 1), { year: 'numeric' });
}
async function draw(tries = 3) { // tries: how often it may ask again by itself
  const box = document.getElementById('live'), id = zone, mine = span;
  if (!box || !id) return;
  box.classList.add('busy');
  const old = () => zone !== id || span !== mine || !box.isConnected;
  let d;
  try { d = await power(id, id === selected && multi(id), mine); } catch (e) {
    if (old()) return;
    box.classList.remove('busy');
    if (mine.kind === 'live' && box.dataset.shows === `${id} live`) return; // keep a chart that is already up
    const total = id === selected && multi(id);
    const busy = ['day', 'week'].includes(mine.kind) && tries > 0 && !/key|set up|answered 404/i.test(e.message); // the source is slow or limits us: ask again by itself
    if (busy) setTimeout(() => { if (!old()) draw(tries - 1); }, 15e3);
    box.innerHTML = `<div class="wait">${busy ? 'The source is slow to answer. Trying again.' : total && !/key|set up/i.test(e.message) ? 'Not every zone has data for this period, so there is no total. Turn on Show zones and pick one.' : /answered 404/.test(e.message) ? 'No data for this period yet.' : /key|set up/i.test(e.message) ? 'Data for this market is being connected.' : 'The source did not answer just now. Try again in a minute.'}</div>`;
    return;
  }
  if (old()) return;
  if (d.refreshing && tries > 0) setTimeout(() => { if (!old()) draw(tries - 1); }, 10e3);
  box.classList.remove('busy');
  box.dataset.shows = `${id} ${mine.kind}`;
  const fuels = Object.keys(d.series), G0 = bins(d.t, fuels.map((f) => d.series[f]), d.resolution, mine.step);
  const n = G0.t.length;
  if (!n) { box.innerHTML = '<div class="wait">No data for this period.</div>'; return; }
  const keep = d.load ? d.load.mw.map((v, i) => i).filter((i) => d.load.mw[i] != null) : [];
  const L0 = bins(keep.map((i) => d.load.t[i]), [keep.map((i) => d.load.mw[i])], d.load?.resolution || d.resolution, mine.step), LV = L0.cols[0];
  const hasLoad = LV.length > 0;
  const long = typeof mine.step !== 'number', bars = long && n <= 62; // averages over days or more are bars, unless there are too many
  const mid = (b) => b.t.map((t, i) => (long ? (t + b.end[i]) / 2 : t));
  const T = mid(G0), LT = mid(L0);
  const t0 = mine.from ?? Math.min(G0.t[0], L0.t[0] ?? Infinity), t1 = mine.to ?? (long ? Math.max(G0.end[n - 1], L0.end.at(-1) ?? 0) : Math.max(T[n - 1], LT.at(-1) ?? 0)); // both charts share the time axis
  const W = Math.max(280, box.clientWidth), P = { l: 30, r: 1, t: 8, b: 20 };
  const x = (ms) => P.l + ((ms - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const pos = (v) => (v > 0 ? v : 0);
  const stacked = (vals) => { let acc = 0; return vals.map((v) => (acc += pos(v))); };
  const stack = T.map((_, i) => stacked(G0.cols.map((c) => c[i])));
  const maxG = Math.max(...stack.map((r) => r[r.length - 1])) * 1.05 || 1;
  const maxL = hasLoad ? Math.max(...LV) : 0, minL = hasLoad ? Math.min(...LV) : 0;
  // one unit for the whole panel, so the figures line up
  const top = Math.max(maxG, maxL), big = top >= 1000, unit = big ? 'GW' : 'MW';
  const num = (mw) => (mw == null ? '–' : big ? (mw / 1000).toFixed(top >= 10000 ? 1 : 2) : mw.toFixed(top >= 100 ? 0 : 1)).replace(/^-(?=[0.]+$)/, '');
  const marks = ticks(t0, t1);
  // Frame shared by both charts: gridlines, value labels and time labels.
  const frame = (H, lo, hi) => {
    const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    const step = niceStep(hi - lo);
    let g = '';
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${+(big ? v / 1000 : v).toFixed(2)}</text>`;
    for (const [at, label] of marks) {
      const bin = bars ? G0.t.findIndex((t, i) => at >= t && at < G0.end[i]) : -1;
      const tx = x(bin < 0 ? at : T[bin]);
      if (tx <= W - 8) g += `<text x="${Math.min(W - 18, Math.max(P.l + 14, tx))}" y="${H - 4}" class="ax" text-anchor="middle">${label}</text>`;
    }
    return { y, g };
  };
  const pts = (ts, y, f) => ts.map((ms, i) => `${x(ms).toFixed(1)},${y(f(i)).toFixed(1)}`);
  const chart = (H, g, label) => `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${label}">${g}<line class="cursor" y1="${P.t}" y2="${H - P.b}" x1="-10" x2="-10"/></svg>`;
  const HG = 200, HL = 140;
  const G = frame(HG, 0, maxG);
  if (bars) {
    G0.t.forEach((t, i) => {
      const a = Math.max(P.l, x(t)), b = Math.min(W - P.r, x(G0.end[i])), gap = Math.min(4, (b - a) * 0.18), w = Math.min(48, b - a - gap), left = (a + b - w) / 2;
      fuels.forEach((f, k) => { const lo = k ? stack[i][k - 1] : 0, hi = stack[i][k]; if (hi > lo) G.g += `<rect x="${left.toFixed(1)}" width="${w.toFixed(1)}" y="${G.y(hi).toFixed(1)}" height="${(G.y(lo) - G.y(hi)).toFixed(1)}" style="fill:${colorOf(f)}"/>`; });
    });
  } else fuels.forEach((f, k) => { G.g += `<polygon points="${pts(T, G.y, (i) => stack[i][k]).concat(pts(T, G.y, (i) => (k ? stack[i][k - 1] : 0)).reverse()).join(' ')}" style="fill:${colorOf(f)}"/>`; });
  let L = null;
  if (hasLoad) {
    const st = niceStep(maxL - minL || maxL || 1);
    L = frame(HL, Math.max(0, Math.floor(minL / st) * st), Math.ceil(maxL / st + 1e-9) * st);
    L.g += `<polyline points="${pts(LT, L.y, (i) => LV[i]).join(' ')}" class="loadline"/>`;
    if (LV.length <= 14) L.g += LT.map((t, i) => `<circle cx="${x(t).toFixed(1)}" cy="${L.y(LV[i]).toFixed(1)}" r="3"/>`).join('');
  }
  const near = (ts, ms) => ts.reduce((b, t, j) => (Math.abs(t - ms) < Math.abs(ts[b] - ms) ? j : b), 0);
  const head = (name, mw, when) => `<div><span>${name}</span><b>${num(mw)}<small>${unit}</small></b></div><div class="when">${when}</div>`;
  const when = (b, i, res) => (long ? nameOf(KIND[b.step], new Date(b.t[i])) : `${native(res) > mine.step ? `${RES[res]} data<br>` : ''}${fmtTime(b.t[i])}`); // name the source's step only when it is coarser than the one picked
  box.innerHTML = `
    ${d.stale ? `<div class="stale">The source isn't answering right now. Showing the last data received, fetched ${fmtTime(Date.parse(d.fetched))}.</div>` : ''}
    <section><div class="now" id="ng"></div>${chart(HG, G.g, 'Generation by fuel, stacked')}</section>
    ${L ? `<section><div class="now" id="nl"></div>${chart(HL, L.g, 'Load')}</section>` : ''}
    <table class="grid mix"><thead><tr><th>Generation by fuel</th><th>${unit}</th><th>Share</th></tr></thead><tbody></tbody></table>`;
  const put = (vals, load, whenG, whenL) => {
    const tot = stacked(vals).at(-1);
    box.querySelector('#ng').innerHTML = head('Generation', tot, whenG);
    if (L) box.querySelector('#nl').innerHTML = head('Load', load, whenL);
    box.querySelector('.mix tbody').innerHTML = fuels.map((f, k) => [f, vals[k]]).reverse().filter(([, v]) => v != null)
      .map(([f, v]) => `<tr><td><i style="background:${colorOf(f)}"></i>${esc(FUELS[f] || f)}</td><td>${num(v)}</td><td class="q">${tot ? Math.round((pos(v) / tot) * 100) : 0}%</td></tr>`).join('');
  };
  const at = (i, j) => put(G0.cols.map((c) => c[i]), LV[j], when(G0, i, d.resolution), L && when(L0, j, d.load.resolution));
  // At rest: the newest reading when live, otherwise the average of the whole period.
  const mean = (v) => { const y = v.filter((a) => a != null); return y.length ? y.reduce((a, b) => a + b, 0) / y.length : null; };
  const name = `Average<br>${mine.name || `since ${new Date(G0.t[0]).getFullYear()}`}`;
  const charts = [...box.querySelectorAll('.chart')], curs = charts.map((c) => c.querySelector('.cursor'));
  const line = (px) => curs.forEach((c) => { c.setAttribute('x1', px); c.setAttribute('x2', px); });
  const rest = () => { line(-10); if (mine.kind === 'live') at(n - 1, LV.length - 1); else put(fuels.map((f) => mean(d.series[f])), hasLoad ? mean(d.load.mw) : null, name, name); };
  rest();
  charts.forEach((ch) => { // pointing at either chart reads both at the same moment
    const read = (e) => {
      const px = new DOMPoint(e.clientX, e.clientY).matrixTransform(ch.getScreenCTM().inverse()).x;
      const i = near(T, t0 + ((px - P.l) / (W - P.l - P.r)) * (t1 - t0));
      line(x(T[i])); at(i, near(LT, T[i]));
    };
    ch.addEventListener('pointermove', read);
    ch.addEventListener('pointerdown', read);
    ch.addEventListener('pointerleave', rest);
  });
}

/* ---------- start ---------- */
function fromHash() {
  const h = location.hash.slice(1).toUpperCase();
  if (cov.zones[h]) select(Object.keys(countries).find((c) => zonesOf(c).includes(h)), h);
  else select(h);
}
window.addEventListener('hashchange', fromHash);
if (location.hash) fromHash();
const wrap = document.getElementById('map');
makeMap(wrap, {
  names: true, ...HOME, attributionControl: { compact: small() },
  // A click opens the country; with the zones switched on, each of them can be clicked.
  target: ({ country, zone: z }) => (split && selected === country && zonesOf(country).length > 1 && zonesOf(country).includes(z) ? { country, zone: z } : { country }),
  pick: (t) => { if (t.zone) openZone(t.zone); else select(t.country); },
}).then((v) => { view = v; mark(); colour(); if (selected) frame(0); })
  .catch((e) => { console.error(e); wrap.classList.add('nomap'); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) select(null); });
setInterval(() => { // new readings every five minutes
  if (document.hidden || document.querySelector('.chart:hover') || (span.to && span.to < Date.now())) return;
  colour(); draw();
}, 300e3);
