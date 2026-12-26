// Map page: click a country for its live generation and load.
import { makeMap, cov, countries, zonesOf, esc, small } from '/js/map.js?v=1';

const panel = document.getElementById('panel');
let selected = null; // country id
let zone = null; // what the charts show: a zone id, or the country id for a country total
let view = null; // the map, once it has loaded
const HOME = { center: [6, 49], zoom: small() ? 2.2 : 3.1 };
const mark = () => view?.mark(selected && { country: selected, ...(zone !== selected && { zone }) });
const frame = (ms) => view?.frame(selected, small() ? 32 : { top: 70, bottom: 70, right: 70, left: 490 }, ms); // clear of the panel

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
  const toggle = multi ? `<div class="seg view" role="group" aria-label="Country or zones">
      <button data-view="${id}" aria-pressed="${total}">Country total</button>
      <button data-view="${zs[0]}" aria-pressed="${byZone}">By zone (${zs.length})</button></div>` : '';
  const tabs = !byZone ? '' : zs.length > 5
    ? `<select class="zsel" id="zsel" aria-label="Zone">${[...zs].sort((a, b) => cov.zones[a].name.localeCompare(cov.zones[b].name)).map((k) => `<option value="${k}"${k === zone ? ' selected' : ''}>${esc(cov.zones[k].name)} (${esc(label(k))})</option>`).join('')}</select>`
    : `<div class="seg" role="group" aria-label="Zone">${zs.map((k) => `<button data-zone="${k}" aria-pressed="${k === zone}" title="${esc(cov.zones[k].name)}">${esc(label(k))}</button>`).join('')}</div>`;
  const sub = byZone && zs.length <= 5 ? cov.zones[zone].name : '';
  panel.innerHTML = `
    <button class="back" id="back">Close</button>
    <div><h1>${esc(countries[id].name)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
    ${toggle}${tabs}
    <div class="live" id="live"><div class="wait">Loading the latest readings</div></div>
    <p class="fine">${srcs.map((x) => { const by = `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>`; return x.credit ? `${by}. ${esc(x.credit)}.` : `Adapted from ${by}, ${x.terms ? `<a href="${esc(x.terms)}" target="_blank" rel="noopener license">${esc(x.licence)}</a>` : esc(x.licence)}.`; }).join(' ')} ${srcs.map((x) => esc(x.caveat || '')).join(' ')}</p>`;
  document.getElementById('back').onclick = () => select(null);
  panel.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => openZone(b.dataset.zone)));
  document.getElementById('zsel')?.addEventListener('change', (e) => openZone(e.target.value));
  panel.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { if (b.getAttribute('aria-pressed') !== 'true') openZone(b.dataset.view); }));
  mark();
  livePower(zone, total);
}
function select(id, z) {
  selected = countries[id] ? id : null;
  document.body.classList.toggle('open', Boolean(selected));
  view?.map.resize();
  if (selected) { detail(selected, z); frame(); }
  else { zone = null; panel.innerHTML = ''; mark(); view?.map.flyTo({ ...HOME, duration: 900 }); }
  history.replaceState(null, '', selected ? `#${z || selected}` : location.pathname);
  panel.scrollTop = 0;
}

/* ---------- live generation and load ---------- */
const color = (f) => `var(--f-${f}, var(--f-other))`; // set in home.css
const powerCache = {};
async function fetchPower(c, total) { // c is a zone id, or a country id when total is true
  const ck = (total ? 'country:' : '') + c;
  if (powerCache[ck] && Date.now() - powerCache[ck].at < 280e3) return powerCache[ck].data;
  let data;
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    globalThis.GT_DEV_PROXY = true;
    const m = await import('/__src/sources.js'); // local preview only: same code the Worker runs
    data = total ? await m.getCountry(c, {}) : await m.getPower(c, {});
  } else {
    const r = await fetch(`/api/power?${total ? 'country' : 'zone'}=${encodeURIComponent(c)}`, { cache: 'no-cache' });
    data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  }
  powerCache[ck] = { at: Date.now(), data };
  return data;
}
const RES = { PT3M: '3 min', PT5M: '5 min', PT15M: '15 min', PT30M: '30 min', PT1H: 'hourly' };
// Every time on the page is in the visitor's own time zone.
const fmtTime = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
const MIN = { PT3M: 3, PT5M: 5, PT15M: 15, PT30M: 30, PT1H: 60 };
const ISO = Object.fromEntries(Object.entries(MIN).map(([k, v]) => [v, k]));
// The time step is one setting for the whole site; a source that is coarser shows its own finest step.
const stepBtns = [...document.querySelectorAll('#step button')];
let gran = 5;
try { gran = +localStorage.getItem('step') || 5; } catch {}
const showStep = () => stepBtns.forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.step === gran)));
stepBtns.forEach((b) => b.addEventListener('click', () => {
  gran = +b.dataset.step;
  try { localStorage.setItem('step', gran); } catch {}
  showStep();
  if (zone) livePower(zone, zone === selected && zonesOf(selected).length > 1);
}));
showStep();
// Average power over longer steps. Never makes a series finer than its source, and leaves out steps that have only just begun.
function average(t, cols, from, to) {
  if (to <= from) return { t, cols, res: from };
  const bins = new Map();
  t.forEach((ts, i) => { const b = Math.floor(Date.parse(ts) / (to * 60e3)); if (!bins.has(b)) bins.set(b, []); bins.get(b).push(i); });
  const keys = [...bins.keys()].sort((a, b) => a - b), full = (k) => bins.get(k).length >= to / from;
  while (keys.length > 1 && !full(keys[0])) keys.shift();
  while (keys.length > 1 && !full(keys[keys.length - 1])) keys.pop();
  const mean = (v, idx) => { const x = idx.map((i) => v[i]).filter((y) => y != null); return x.length ? x.reduce((a, b) => a + b, 0) / x.length : null; };
  return { t: keys.map((k) => new Date(k * to * 60e3).toISOString()), cols: cols.map((v) => keys.map((k) => mean(v, bins.get(k)))), res: to };
}
function atStep(d, step) {
  const names = Object.keys(d.series), g = average(d.t, names.map((f) => d.series[f]), MIN[d.resolution], step);
  const l = d.load?.t.length ? average(d.load.t, [d.load.mw], MIN[d.load.resolution], step) : null;
  return { ...d, t: g.t, resolution: ISO[g.res], series: Object.fromEntries(names.map((f, i) => [f, g.cols[i]])), load: l ? { ...d.load, t: l.t, mw: l.cols[0], resolution: ISO[l.res] } : d.load };
}
const niceStep = (max) => { const p = 10 ** Math.floor(Math.log10(max / 3)); return [1, 2, 5, 10].map((k) => k * p).find((v) => max / v <= 4.5); };
async function livePower(id, total) { // id is a zone id, or a country id for a country total
  const box = document.getElementById('live');
  let d;
  try { d = await fetchPower(id, total); } catch (e) {
    if (zone !== id || !box.isConnected || box.querySelector('.chart')) return; // keep a chart that is already up
    box.innerHTML = `<div class="wait">${esc(/key|not set up/i.test(e.message) ? 'Live data for this market is being connected.' : 'The source did not answer just now. Try again in a minute.')}</div>`;
    return;
  }
  if (zone !== id || !box.isConnected) return;
  d = atStep(d, gran);
  const T = d.t.map(Date.parse);
  const fuels = Object.keys(d.series);
  const n = T.length;
  if (!n) { box.innerHTML = '<div class="wait">No recent data.</div>'; return; }
  const LT = d.load ? d.load.t.map(Date.parse) : [], LV = d.load ? d.load.mw : [];
  const hasLoad = LT.length > 1;
  const W = Math.max(280, box.clientWidth), P = { l: 30, r: 1, t: 8, b: 20 };
  const t0 = Math.min(T[0], LT[0] ?? Infinity), t1 = Math.max(T[n - 1], LT[LT.length - 1] ?? -Infinity); // both charts share the time axis
  const x = (ms) => P.l + ((ms - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const pos = (v) => (v > 0 ? v : 0);
  const stack = T.map((_, i) => { let acc = 0; return fuels.map((f) => (acc += pos(d.series[f][i]))); });
  const maxG = Math.max(...stack.map((r) => r[r.length - 1])) * 1.05 || 1;
  const maxL = hasLoad ? Math.max(...LV) : 0, minL = hasLoad ? Math.min(...LV) : 0;
  // one unit for the whole panel, so the figures line up
  const top = Math.max(maxG, maxL), big = top >= 1000, unit = big ? 'GW' : 'MW';
  const num = (mw) => (mw == null ? '–' : big ? (mw / 1000).toFixed(top >= 10000 ? 1 : 2) : mw.toFixed(top >= 100 ? 0 : 1)).replace(/^-(?=[0.]+$)/, '');
  // Frame shared by both charts: gridlines, value labels and time labels.
  const frame = (H, lo, hi) => {
    const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    const step = niceStep(hi - lo);
    let g = '';
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${+(big ? v / 1000 : v).toFixed(2)}</text>`;
    const span = t1 - t0, hours = span > 36 * 3600e3 ? 24 : span > 12 * 3600e3 ? 6 : 2;
    const d0 = new Date(t0); d0.setHours(0, 0, 0, 0);
    for (let k = 0; ; k += hours) { // ticks on the visitor's own midnight and hours
      const at = new Date(d0); at.setHours(k);
      if (at > t1) break;
      if (at < t0) continue;
      const tx = Math.min(W - 18, Math.max(P.l + 16, x(+at)));
      g += `<text x="${tx}" y="${H - 4}" class="ax" text-anchor="middle">${at.toLocaleString('en-GB', at.getHours() === 0 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' })}</text>`;
    }
    return { y, g };
  };
  const pts = (ts, y, f) => ts.map((ms, i) => `${x(ms).toFixed(1)},${y(f(i)).toFixed(1)}`);
  const chart = (H, g, label) => `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${label}">${g}<line class="cursor" y1="${P.t}" y2="${H - P.b}" x1="-10" x2="-10"/></svg>`;
  const HG = 200, HL = 140;
  const G = frame(HG, 0, maxG);
  fuels.forEach((f, k) => { G.g += `<polygon points="${pts(T, G.y, (i) => stack[i][k]).concat(pts(T, G.y, (i) => (k ? stack[i][k - 1] : 0)).reverse()).join(' ')}" style="fill:${color(f)}"/>`; });
  let L = null;
  if (hasLoad) {
    const st = niceStep(maxL - minL || maxL || 1);
    L = frame(HL, Math.max(0, Math.floor(minL / st) * st), Math.ceil(maxL / st + 1e-9) * st);
    L.g += `<polyline points="${pts(LT, L.y, (i) => LV[i]).join(' ')}" class="loadline"/>`;
  }
  const last = n - 1;
  const near = (ts, ms) => ts.reduce((b, t, j) => (Math.abs(t - ms) < Math.abs(ts[b] - ms) ? j : b), 0);
  const head = (name, mw, ms, res) => `<div><span>${name}</span><b>${num(mw)}<small>${unit}</small></b></div><div class="when">${MIN[res] === gran ? '' : `${RES[res]} data<br>`}${fmtTime(ms)}</div>`; // name the step only when it differs from the one picked
  box.innerHTML = `
    ${d.stale ? `<div class="stale">The source isn't answering right now. Showing the last data received, fetched ${fmtTime(Date.parse(d.fetched))}.</div>` : ''}
    <section><div class="now" id="ng"></div>${chart(HG, G.g, 'Generation by fuel, stacked')}</section>
    ${L ? `<section><div class="now" id="nl"></div>${chart(HL, L.g, 'Load')}</section>` : ''}
    <table class="grid mix"><thead><tr><th>Generation by fuel</th><th>${unit}</th><th>Share</th></tr></thead><tbody></tbody></table>`;
  const put = (i, j) => {
    const tot = stack[i][stack[i].length - 1];
    box.querySelector('#ng').innerHTML = head('Generation', tot, T[i], d.resolution);
    if (L) box.querySelector('#nl').innerHTML = head('Load', LV[j], LT[j], d.load.resolution);
    box.querySelector('.mix tbody').innerHTML = fuels.slice().reverse().filter((f) => d.series[f][i] !== null).map((f) => { const v = d.series[f][i]; return `<tr><td><i style="background:${color(f)}"></i>${esc(d.fuels[f])}</td><td>${num(v)}</td><td class="q">${tot ? Math.round((pos(v) / tot) * 100) : 0}%</td></tr>`; }).join('');
  };
  const charts = [...box.querySelectorAll('.chart')], curs = charts.map((c) => c.querySelector('.cursor'));
  const mark = (px) => curs.forEach((c) => { c.setAttribute('x1', px); c.setAttribute('x2', px); });
  const rest = () => { mark(-10); put(last, LT.length - 1); };
  rest();
  charts.forEach((ch) => { // pointing at either chart reads both at the same moment
    const at = (e) => {
      const px = new DOMPoint(e.clientX, e.clientY).matrixTransform(ch.getScreenCTM().inverse()).x;
      const ms = Math.min(t1, Math.max(t0, t0 + ((px - P.l) / (W - P.l - P.r)) * (t1 - t0)));
      mark(x(ms)); put(near(T, ms), near(LT, ms));
    };
    ch.addEventListener('pointermove', at);
    ch.addEventListener('pointerdown', at);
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
  // The first click on a country opens its total; from there, each of its zones can be clicked.
  target: ({ country, zone: z }) => (selected === country && zonesOf(country).length > 1 && zonesOf(country).includes(z) ? { country, zone: z } : { country }),
  pick: (t) => { if (t.zone) openZone(t.zone); else select(t.country); },
}).then((v) => { view = v; mark(); if (selected) frame(0); })
  .catch((e) => { console.error(e); wrap.classList.add('nomap'); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) select(null); });
setInterval(() => { // new readings every five minutes
  if (!document.hidden && zone && !document.querySelector('.chart:hover')) livePower(zone, zone === selected && zonesOf(selected).length > 1);
}, 300e3);
