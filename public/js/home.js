// Landing page: world map of live power generation and load. No dependencies.
const [geo, cov] = await Promise.all([
  fetch('/data/world-geo.json').then((r) => r.json()),
  fetch('/data/coverage.json', { cache: 'no-cache' }).then((r) => r.json()),
]);

const NS = 'http://www.w3.org/2000/svg';
const svg = document.getElementById('map');
const wrap = document.getElementById('map-wrap');
const tip = document.getElementById('tip');
const panel = document.getElementById('panel');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let selected = null;
const byId = Object.fromEntries(geo.countries.map((c) => [c.id, c]));
byId.US.name = 'United States';
const zonesOf = (id) => cov.countries[id]?.zones || [];
const covered = (id) => Boolean(cov.countries[id]);
const small = () => innerWidth <= 860;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- draw ---------- */
svg.innerHTML = '<defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4"/><path d="M0 0V4"/></pattern></defs>';
const el = (tag, parent, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.appendChild(n); return n; };
const hatch = svg.querySelector('#hatch');
const root = el('g', svg, {}), names = el('g', svg, {});
const paths = {}, labels = {};
// covered countries last, so their outlines are never hidden by a neighbour
for (const c of [...geo.countries].sort((a, b) => covered(a.id) - covered(b.id))) {
  paths[c.id] = el('path', root, { d: c.d, class: covered(c.id) ? 'cty on' : 'cty', 'data-id': c.id });
}
// The box of a country's main land area, leaving out far-away islands.
const boxes = {};
function mainBox(id) {
  if (boxes[id]) return boxes[id];
  const parts = byId[id].d.split('M').filter(Boolean).map((d) => { const p = el('path', root, { d: `M${d}` }); const b = p.getBBox(); p.remove(); return b; });
  const m = parts.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
  const reach = Math.max(m.width, m.height), cx = m.x + m.width / 2, cy = m.y + m.height / 2;
  const near = parts.filter((b) => Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy) < reach);
  const x = Math.min(...near.map((b) => b.x)), y = Math.min(...near.map((b) => b.y));
  return (boxes[id] = { x, y, w: Math.max(...near.map((b) => b.x + b.width)) - x, h: Math.max(...near.map((b) => b.y + b.height)) - y, main: m.width, cx, cy });
}
for (const id of Object.keys(cov.countries)) if (id !== 'LU') { const b = mainBox(id); labels[id] = el('text', names, { x: b.cx, y: b.cy, class: 'lbl' }); }

/* ---------- view: pan, zoom, fly ---------- */
const land = root.getBBox();
const LIMITS = { x: land.x, y: land.y, w: land.width, h: land.height };
const REGIONS = { world: LIMITS, europe: { x: 734, y: 36, w: 180, h: 150 }, america: { x: 260, y: 90, w: 330, h: 190 }, pacific: { x: 1270, y: 440, w: 260, h: 200 } };
let view = { x: 0, y: 0, w: 1, h: 1 }, home = null, flight = 0;
// Grow a box to the shape of the map area, with some margin.
function fit(b, m = 1.08) {
  const r = (svg.clientWidth || 1) / (svg.clientHeight || 1);
  let w = b.w * m, h = b.h * m;
  if (w / h < r) w = h * r; else h = w / r;
  return { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
}
function setView(v) {
  const cx = Math.min(LIMITS.x + LIMITS.w, Math.max(LIMITS.x, v.x + v.w / 2)), cy = Math.min(LIMITS.y + LIMITS.h, Math.max(LIMITS.y, v.y + v.h / 2));
  view = { x: cx - v.w / 2, y: cy - v.h / 2, w: v.w, h: v.h };
  svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  const px = view.w / (svg.clientWidth || 1); // map units per screen pixel
  hatch.setAttribute('patternTransform', `scale(${px}) rotate(45)`);
  for (const id in labels) {
    const t = labels[id], room = mainBox(id).main / px;
    t.setAttribute('font-size', 12 * px);
    t.setAttribute('dy', 4 * px);
    const short = id === 'GB' ? 'UK' : id; // the UK is too narrow for its full name
    const text = room > byId[id].name.length * 7 + 44 && id !== 'GB' ? byId[id].name : room > 34 ? short : '';
    if (t.textContent !== text) t.textContent = text;
  }
}
function flyTo(to) {
  cancelAnimationFrame(flight);
  if (calm || !home) return setView(to);
  const from = { ...view }, t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / 550), e = 1 - (1 - t) ** 3;
    const w = from.w * (to.w / from.w) ** e; // zoom evenly, then place the centre
    const k = Math.abs(to.w - from.w) < 1e-3 ? e : (w - from.w) / (to.w - from.w);
    const mix = (a, b) => a + (b - a) * k;
    const h = w * (to.h / to.w);
    setView({ x: mix(from.x + from.w / 2, to.x + to.w / 2) - w / 2, y: mix(from.y + from.h / 2, to.y + to.h / 2) - h / 2, w, h });
    if (t < 1) flight = requestAnimationFrame(tick);
  };
  flight = requestAnimationFrame(tick);
}
const regionBtns = [...document.querySelectorAll('#regions button')];
const markRegion = (r) => regionBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.r === r)));
regionBtns.forEach((b) => b.addEventListener('click', () => { markRegion(b.dataset.r); flyTo(fit(REGIONS[b.dataset.r], b.dataset.r === 'world' ? 1.08 : 1)); }));
function zoomAt(f, cx, cy) {
  cancelAnimationFrame(flight);
  markRegion(null);
  const w = Math.min(home.w, Math.max(home.w / 40, view.w / f)), k = w / view.w;
  setView({ x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w, h: view.h * k });
}
new ResizeObserver(() => {
  if (!svg.clientWidth) return;
  const first = !home, zoom = first ? 1 : home.w / view.w, c = { x: view.x + view.w / 2, y: view.y + view.h / 2 };
  home = fit(LIMITS);
  if (first && !selected && small()) { markRegion('europe'); setView(fit(REGIONS.europe, 1)); } // the whole world is too small on a phone
  else if (first) setView(selected ? countryView(selected) : home);
  else setView({ x: c.x - home.w / zoom / 2, y: c.y - home.h / zoom / 2, w: home.w / zoom, h: home.h / zoom });
}).observe(svg);
function countryView(id) {
  const v = fit(mainBox(id), 1.7), min = fit(LIMITS).w / 14;
  if (v.w >= min) return v;
  const k = min / v.w;
  return { x: v.x - (v.w * (k - 1)) / 2, y: v.y - (v.h * (k - 1)) / 2, w: v.w * k, h: v.h * k };
}
const toSvg = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y]; };
svg.addEventListener('wheel', (e) => {
  if (e.deltaY > 0 && view.w >= home.w - 0.5) return; // fully zoomed out: let the page scroll
  e.preventDefault();
  zoomAt(Math.exp(-Math.max(-120, Math.min(120, e.deltaMode ? e.deltaY * 30 : e.deltaY)) * 0.0022), ...toSvg(e.clientX, e.clientY));
}, { passive: false });
const ptrs = new Map();
let start = null, moved = false, pinch = null;
svg.addEventListener('pointerdown', (e) => {
  cancelAnimationFrame(flight);
  svg.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  start = { x: e.clientX, y: e.clientY, view: { ...view }, target: e.target };
  moved = false; pinch = null;
});
svg.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId)) return hover(e);
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (ptrs.size === 2) {
    const [[x1, y1], [x2, y2]] = [...ptrs.values()];
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (pinch) zoomAt(d / pinch, ...toSvg((x1 + x2) / 2, (y1 + y2) / 2));
    pinch = d; moved = true; return;
  }
  if (pinch) return; // one finger left after a pinch
  const dx = e.clientX - start.x, dy = e.clientY - start.y;
  if (!moved && Math.abs(dx) + Math.abs(dy) > 4) { moved = true; svg.classList.add('drag'); tip.style.display = 'none'; markRegion(null); }
  if (moved) { const s = start.view.w / svg.clientWidth; setView({ ...start.view, x: start.view.x - dx * s, y: start.view.y - dy * s }); }
});
svg.addEventListener('pointerup', (e) => {
  ptrs.delete(e.pointerId);
  if (ptrs.size) return;
  svg.classList.remove('drag');
  const id = start?.target.dataset?.id;
  if (!moved && covered(id)) select(id);
});
svg.addEventListener('pointercancel', (e) => { ptrs.delete(e.pointerId); moved = true; svg.classList.remove('drag'); });
svg.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
const mid = () => [view.x + view.w / 2, view.y + view.h / 2];
document.getElementById('zin').onclick = () => zoomAt(1.6, ...mid());
document.getElementById('zout').onclick = () => zoomAt(1 / 1.6, ...mid());

/* ---------- latest reading per country: colours the map, fills the table ---------- */
const latest = {}; // id -> { gen, load, share, at } or { error }
const nameOf = (id) => (id === 'DE' ? 'Germany and Luxembourg' : byId[id].name); // one bidding zone
const listed = Object.keys(cov.countries).filter((id) => id !== 'LU').sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
function summarise(d) {
  const i = d.t.length - 1;
  let gen = 0, green = 0;
  for (const f in d.series) { const v = Math.max(0, d.series[f][i] ?? 0); gen += v; if (f === 'solar' || f.startsWith('wind')) green += v; }
  return { gen, load: d.load?.mw.length ? d.load.mw[d.load.mw.length - 1] : null, share: gen ? (100 * green) / gen : null, at: Date.parse(d.t[i]) };
}
function show(id) {
  const r = latest[id];
  if (r?.share != null) for (const k of id === 'DE' ? ['DE', 'LU'] : [id]) {
    const step = Math.min(5, Math.floor(r.share / 20) + 1); // five steps of 20%
    paths[k].dataset.step = step;
    if (labels[k]) labels[k].dataset.step = step;
  }
  const row = panel.querySelector(`tr[data-id="${id}"]`);
  if (row) row.innerHTML = cells(id);
}
const cells = (id) => {
  const r = latest[id];
  return `<td><button>${esc(nameOf(id))}</button></td>${r?.gen != null
    ? `<td>${gw1(r.gen)}</td><td>${gw1(r.load)}</td><td>${r.share === null ? '–' : `${Math.round(r.share)}%`}</td>`
    : r ? '<td colspan="3" class="q">' + problem(r) + '</td>' : '<td class="q">…</td><td class="q">…</td><td class="q">…</td>'}`;
};
const problem = (r) => (/key|not set up/i.test(r.error) ? 'Being connected' : 'No answer right now');
const gw1 = (mw) => (mw == null ? '–' : (mw / 1000).toFixed(1));
async function refresh() {
  const queue = [...listed].sort((a, b) => zonesOf(a).length - zonesOf(b).length); // quick ones first
  await Promise.all([1, 2, 3].map(async () => {
    for (let id; (id = queue.shift());) {
      const zs = zonesOf(id);
      try { latest[id] = summarise(await (zs.length > 1 ? fetchPower(id, true) : fetchPower(zs[0], false))); } catch (e) { latest[id] ??= { error: e.message }; }
      show(id);
    }
  }));
}

/* ---------- hover ---------- */
function hover(e) {
  if (e.pointerType !== 'mouse') return;
  let id = e.target.dataset?.id;
  if (!id) { tip.style.display = 'none'; return; }
  if (id === 'LU') id = 'DE';
  const r = latest[id];
  tip.innerHTML = !covered(id) ? `<b>${esc(byId[id].name)}</b><div>Not covered yet</div>`
    : `<b>${esc(nameOf(id))}</b>${r?.gen != null
      ? `<div><span>Generation</span><span>${gw1(r.gen)} GW</span></div><div><span>Load</span><span>${gw1(r.load)} GW</span></div><div><span>Wind and solar</span><span>${r.share === null ? '–' : `${Math.round(r.share)}%`}</span></div><small>${fmtTime(r.at)}</small>`
      : `<div>${r ? problem(r) : 'Loading'}</div>`}`;
  tip.style.display = 'block';
  const b = wrap.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  tip.style.left = `${x + 16 + tip.offsetWidth > b.width ? x - tip.offsetWidth - 12 : x + 16}px`;
  tip.style.top = `${y + 16 + tip.offsetHeight > b.height ? y - tip.offsetHeight - 12 : y + 16}px`;
}

/* ---------- panel ---------- */
function overview() {
  zone = null;
  panel.innerHTML = `
    <h1>Live power generation and load</h1>
    <table class="grid countries">
      <thead><tr><th>Country</th><th>Generation, GW</th><th>Load, GW</th><th>Wind, solar</th></tr></thead>
      <tbody>${listed.map((id) => `<tr data-id="${id}">${cells(id)}</tr>`).join('')}</tbody>
    </table>`;
  panel.querySelector('tbody').addEventListener('click', (e) => { const r = e.target.closest('tr'); if (r) select(r.dataset.id); });
}
let zone = null; // what the chart shows: a zone id, or the country id for a country total
function detail(id, z) {
  const zs = zonesOf(id);
  const multi = zs.length > 1;
  const byZone = multi && zs.includes(z);
  zone = multi ? (byZone ? z : id) : zs[0] || null;
  const total = multi && !byZone;
  const srcs = [...new Set((total ? zs : zone ? [zone] : []).flatMap((k) => cov.zones[k].data.map((r) => r[2])))].map((k) => cov.sources[k]);
  const label = (k) => k.replace(/^(US|AU)-/, '');
  const toggle = multi ? `<div class="seg view" role="group" aria-label="Country or zones">
      <button data-view="${id}" aria-pressed="${total}">Country total</button>
      <button data-view="${zs[0]}" aria-pressed="${byZone}">By zone (${zs.length})</button></div>` : '';
  const tabs = !byZone ? '' : zs.length > 5
    ? `<select class="zsel" id="zsel" aria-label="Zone">${[...zs].sort((a, b) => cov.zones[a].name.localeCompare(cov.zones[b].name)).map((k) => `<option value="${k}"${k === zone ? ' selected' : ''}>${esc(cov.zones[k].name)} (${esc(label(k))})</option>`).join('')}</select>`
    : `<div class="seg" role="group" aria-label="Zone">${zs.map((k) => `<button data-zone="${k}" aria-pressed="${k === zone}" title="${esc(cov.zones[k].name)}">${esc(label(k))}</button>`).join('')}</div>`;
  const sub = !zone ? 'Not covered yet' : byZone && zs.length <= 5 ? cov.zones[zone].name : '';
  panel.innerHTML = `
    <button class="back" id="back">← All countries</button>
    <div><h1>${esc(zone ? nameOf(id === 'LU' ? 'DE' : id) : byId[id].name)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
    ${toggle}${tabs}
    ${zone ? '<div class="live" id="live"><div class="wait">Loading the latest readings</div></div>' : ''}
    ${srcs.length ? `<p class="fine">Source: ${srcs.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>, ${esc(x.licence)}`).join('; ')}. ${srcs.map((x) => esc(x.caveat || '')).join(' ')}</p>` : ''}`;
  document.getElementById('back').onclick = () => select(null);
  const go = (k) => { detail(id, k); history.replaceState(null, '', `#${k}`); };
  panel.querySelectorAll('[data-zone]').forEach((b) => b.addEventListener('click', () => go(b.dataset.zone)));
  document.getElementById('zsel')?.addEventListener('change', (e) => go(e.target.value));
  panel.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { if (b.getAttribute('aria-pressed') !== 'true') go(b.dataset.view); }));
  if (zone) livePower(zone, total);
}
function select(id, zoneArg) {
  if (selected) paths[selected]?.classList.remove('sel');
  const had = selected;
  selected = id && byId[id] ? id : null;
  if (selected) {
    const p = paths[selected]; p.classList.add('sel'); root.appendChild(p);
    detail(selected, zoneArg);
    markRegion(null);
    if (home) flyTo(countryView(selected));
  } else {
    overview();
    if (had && home) { const v = small() ? 'europe' : 'world'; markRegion(v); flyTo(v === 'world' ? home : fit(REGIONS.europe, 1)); }
  }
  history.replaceState(null, '', selected && selected.length === 2 ? `#${zoneArg || selected}` : location.pathname);
  panel.scrollTop = 0;
  if (small() && panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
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
const fmtTime = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const MIN = { PT3M: 3, PT5M: 5, PT15M: 15, PT30M: 30, PT1H: 60 };
const ISO = Object.fromEntries(Object.entries(MIN).map(([k, v]) => [v, k]));
let gran = 0; // chosen time step in minutes; 0 is the finest the source has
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
  const finest = MIN[d.resolution], step = Math.max(gran, finest);
  const steps = [finest, 15, 30, 60].filter((v, i) => !i || v > finest);
  d = atStep(d, step);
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
    const span = t1 - t0, tick = span > 36 * 3600e3 ? 86400e3 : span > 12 * 3600e3 ? 6 * 3600e3 : 2 * 3600e3;
    for (let ms = Math.ceil(t0 / tick) * tick; ms <= t1; ms += tick) {
      const day = ms % 86400e3 === 0, tx = Math.min(W - 18, Math.max(P.l + 16, x(ms)));
      g += `<text x="${tx}" y="${H - 4}" class="ax" text-anchor="middle">${new Date(ms).toLocaleString('en-GB', day ? { day: 'numeric', month: 'short', timeZone: 'UTC' } : { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })}</text>`;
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
  const head = (name, mw, ms, res) => `<div><span>${name}</span><b>${num(mw)}<small>${unit}</small></b></div><div class="when">${MIN[res] === step ? '' : `${RES[res]} data<br>`}${fmtTime(ms)}</div>`; // name the step only when it differs from the one picked
  const picker = steps.length < 2 ? '' : `<div class="seg" role="group" aria-label="Time step">${steps.map((v) => `<button data-step="${v}" aria-pressed="${v === step}">${v === 60 ? '1 hour' : `${v} min`}</button>`).join('')}</div>`;
  const refocus = box.contains(document.activeElement) && document.activeElement.dataset.step;
  box.innerHTML = `
    ${picker}
    ${d.stale ? `<div class="stale">The source isn't answering right now. Showing the last data received, fetched ${fmtTime(Date.parse(d.fetched))}.</div>` : ''}
    <section><div class="now" id="ng"></div>${chart(HG, G.g, 'Generation by fuel, stacked')}</section>
    ${L ? `<section><div class="now" id="nl"></div>${chart(HL, L.g, 'Load')}</section>` : ''}
    <table class="grid mix"><thead><tr><th>Generation by fuel</th><th>${unit}</th><th>Share</th></tr></thead><tbody></tbody></table>`;
  box.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => { gran = +b.dataset.step === finest ? 0 : +b.dataset.step; livePower(id, total); }));
  if (refocus) box.querySelector(`[data-step="${step}"]`)?.focus();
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

/* ---------- sources list ---------- */
document.getElementById('src').innerHTML = Object.values(cov.sources).map((s) =>
  `<tr><td><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>${s.credit ? `<small>${esc(s.credit)}</small>` : ''}</td><td>${s.terms ? `<a href="${esc(s.terms)}" target="_blank" rel="noopener license">${esc(s.licence)}</a>` : esc(s.licence)}</td></tr>`).join('');

function fromHash() {
  const h = location.hash.slice(1).toUpperCase();
  if (cov.zones[h]) select(Object.keys(cov.countries).find((c) => c !== 'LU' && cov.countries[c].zones.includes(h)), h);
  else select(h && byId[h] ? h : null);
}
window.addEventListener('hashchange', fromHash);
fromHash();

/* ---------- new readings every five minutes ---------- */
refresh();
setInterval(() => {
  if (document.hidden) return;
  refresh();
  if (zone && !document.querySelector('.chart:hover')) livePower(zone, zone === selected && zonesOf(selected).length > 1);
}, 300e3);
