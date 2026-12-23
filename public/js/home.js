// Landing page: world coverage map. No dependencies.
const [geo, cov] = await Promise.all([
  fetch('/data/world-geo.json').then((r) => r.json()),
  fetch('/data/coverage.json', { cache: 'no-cache' }).then((r) => r.json()),
]);

const LAYERS = {
  power: {
    name: 'Power', color: 'var(--p3)',
    levels: {
      3: ['Grid data, open licence', 'var(--p3)'],
      2: ['Flows open, grid data requested', 'var(--p2)'],
      1: ['Monthly or yearly (Ember)', 'var(--p1)'],
    },
    fallback: 1,
  },
  gas: {
    name: 'Gas', color: 'var(--g3)',
    levels: {
      3: ['Flows, supply or demand, open', 'var(--g3)'],
      2: ['Storage and LNG, flows requested', 'var(--g2)'],
      1: ['Requested or licence check', 'var(--g1)'],
    },
    fallback: 0,
  },
};
const EMBER = { level: 1, data: [['Generation by fuel, demand, emissions', 'Monthly or yearly', 'ember']] };

const NS = 'http://www.w3.org/2000/svg';
const svg = document.getElementById('map');
const wrap = document.getElementById('map-wrap');
const tip = document.getElementById('tip');
const panel = document.getElementById('panel');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let layer = 'power';
let selected = null;
const byId = Object.fromEntries(geo.countries.map((c) => [c.id, c]));

function info(id, l) {
  const c = cov.countries[id]?.[l];
  if (c) return c;
  if (l === 'power') return EMBER;
  return { level: 0, data: [] };
}
const fill = (id, l = layer) => LAYERS[l].levels[info(id, l).level]?.[1] || 'var(--none)';

/* ---------- draw ---------- */
svg.setAttribute('viewBox', `0 0 ${geo.width} ${geo.height}`);
const root = document.createElementNS(NS, 'g');
svg.appendChild(root);
const paths = {};
for (const c of geo.countries) {
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', c.d);
  p.setAttribute('class', 'cty');
  p.dataset.id = c.id;
  root.appendChild(p);
  paths[c.id] = p;
}
function paint() { for (const id in paths) paths[id].style.fill = fill(id); }

/* ---------- pan and zoom ---------- */
const bb = root.getBBox();
const pad = 12;
const home = { x: bb.x - pad, y: bb.y - pad, w: bb.width + 2 * pad, h: bb.height + 2 * pad };
let view = { ...home };
svg.setAttribute('viewBox', `${home.x} ${home.y} ${home.w} ${home.h}`);
const setView = (v) => { view = v; svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`); };
function zoomAt(f, cx, cy) {
  const w = Math.min(home.w * 1.2, Math.max(home.w / 14, view.w / f));
  const k = w / view.w;
  setView({ x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w, h: view.h * k });
}
const toSvg = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y]; };
svg.addEventListener('wheel', (e) => { e.preventDefault(); const [x, y] = toSvg(e.clientX, e.clientY); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, x, y); }, { passive: false });
const ptrs = new Map();
let start = null, moved = false, pinch = null;
svg.addEventListener('pointerdown', (e) => {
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
    if (pinch) { const [cx, cy] = toSvg((x1 + x2) / 2, (y1 + y2) / 2); zoomAt(d / pinch, cx, cy); }
    pinch = d; moved = true; return;
  }
  const dx = e.clientX - start.x, dy = e.clientY - start.y;
  if (!moved && Math.abs(dx) + Math.abs(dy) > 4) { moved = true; svg.classList.add('drag'); tip.style.display = 'none'; }
  if (moved) {
    const s = Math.max(start.view.w / svg.clientWidth, start.view.h / svg.clientHeight);
    setView({ ...start.view, x: start.view.x - dx * s, y: start.view.y - dy * s });
  }
});
const end = (e) => {
  ptrs.delete(e.pointerId);
  if (ptrs.size) return;
  svg.classList.remove('drag');
  if (!moved && start) select(start.target.dataset?.id || null);
};
svg.addEventListener('pointerup', end);
svg.addEventListener('pointercancel', (e) => { ptrs.delete(e.pointerId); moved = true; svg.classList.remove('drag'); });
svg.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
const mid = () => [view.x + view.w / 2, view.y + view.h / 2];
document.getElementById('zin').onclick = () => zoomAt(1.5, ...mid());
document.getElementById('zout').onclick = () => zoomAt(1 / 1.5, ...mid());
document.getElementById('zhome').onclick = () => setView({ ...home });

/* ---------- hover ---------- */
function hover(e) {
  if (e.pointerType !== 'mouse') return;
  const id = e.target.dataset?.id;
  if (!id) { tip.style.display = 'none'; return; }
  const c = byId[id];
  const lv = info(id, layer).level;
  const label = LAYERS[layer].levels[lv]?.[0] || 'Not covered yet';
  tip.innerHTML = `<b>${esc(c.name)}</b><span>${LAYERS[layer].name}: ${esc(label)}</span>`;
  const r = wrap.getBoundingClientRect();
  tip.style.left = `${e.clientX - r.left}px`;
  tip.style.top = `${e.clientY - r.top}px`;
  tip.style.display = 'block';
}

/* ---------- panel ---------- */
function counts(l) {
  const n = { 3: 0, 2: 0, 1: 0 };
  for (const c of geo.countries) { const lv = info(c.id, l).level; if (n[lv] !== undefined) n[lv]++; }
  return n;
}
function overview() {
  const L = LAYERS[layer];
  const n = counts(layer);
  const p = counts('power'), g = counts('gas');
  const waiting = Object.values(cov.countries).filter((c) => /requested/.test((c.power?.note || '') + (c.gas?.note || ''))).length;
  panel.innerHTML = `
    <h1>Gas and power data for every market. One clean API.</h1>
    <p>Official data from grid operators and energy agencies, cleaned into one format, with the source and licence on every series.</p>
    <div class="seg" role="group" aria-label="Map layer">
      ${Object.entries(LAYERS).map(([k, v]) => `<button data-layer="${k}" aria-pressed="${k === layer}"><i style="background:${v.color}"></i>${v.name}</button>`).join('')}
    </div>
    <div>
      <p class="lab">${L.name} coverage</p>
      <div class="legend">
        ${[3, 2, 1].map((lv) => `<div><i style="background:${L.levels[lv][1]}"></i>${L.levels[lv][0]}<span class="num">${lv > 1 ? n[lv] : ''}</span></div>`).join('')}
        ${layer === 'gas' ? '<div><i style="background:var(--none)"></i>Not covered yet<span class="num"></span></div>' : ''}
      </div>
    </div>
    <div class="kv">
      <div><div class="num">${p[3]}</div><div class="l">power markets, open grid data</div></div>
      <div><div class="num">${g[3]}</div><div class="l">gas markets, open flows or demand</div></div>
      <div><div class="num">${waiting}</div><div class="l">countries waiting on operator permission</div></div>
      <div><div class="num">215</div><div class="l">countries with yearly power data (Ember)</div></div>
    </div>
    <p class="hint">Click a country to see its datasets and sources. Scroll or pinch to zoom.</p>`;
  panel.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => { layer = b.dataset.layer; paint(); overview(); }));
}
function section(l, id) {
  const L = LAYERS[l];
  const c = info(id, l);
  const status = L.levels[c.level]?.[0] || 'Not covered yet';
  const rows = c.data.map(([what, res, src]) => {
    const s = cov.sources[src];
    return `<div class="row"><span>${esc(what)}</span><span class="r">${esc(res)}</span>
      <span class="s"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a> · ${esc(s.licence)}</span></div>`;
  }).join('');
  return `<div class="sec">
    <div class="sec-h"><i style="background:${L.levels[c.level]?.[1] || 'var(--none)'}"></i>${L.name}<em>${esc(status)}</em></div>
    ${rows || '<div class="empty">No data yet.</div>'}
    ${c.note ? `<div class="note">${esc(c.note)}</div>` : ''}
  </div>`;
}
function detail(id) {
  const c = byId[id];
  panel.innerHTML = `
    <button class="back" id="back">← All countries</button>
    <div class="ctry"><h1>${esc(c.name)}<span>${id.length === 2 ? id : ''}</span></h1></div>
    ${LIVE.includes(id) ? '<div class="live" id="live"><div class="live-h">Generation and load<em>loading…</em></div><div class="live-wait"></div></div>' : ''}
    ${section('power', id)}
    ${section('gas', id)}
    <p class="hint">Every series keeps its source and licence in the API.</p>`;
  document.getElementById('back').onclick = () => select(null);
  if (LIVE.includes(id)) livePower(id);
}
function select(id) {
  if (selected) paths[selected]?.classList.remove('sel');
  selected = id && byId[id] ? id : null;
  if (selected) { const p = paths[selected]; p.classList.add('sel'); root.appendChild(p); detail(selected); }
  else overview();
  history.replaceState(null, '', selected && selected.length === 2 ? `#${selected}` : location.pathname);
  panel.scrollTop = 0;
}

/* ---------- live generation and load ---------- */
const LIVE = ['DE', 'FR', 'GB', 'BE', 'DK', 'US'];
const FUEL_COLORS = {
  nuclear: '#9d7fe0', lignite: '#8a6a4b', coal: '#5f5f69', gas: '#e8834f', oil: '#c4524f', thermal: '#d08b5b',
  biomass: '#6fae58', hydro: '#3d86c6', pumped_storage: '#78b4e0', wind_onshore: '#4fc1a4', wind_offshore: '#2b9784',
  wind: '#43b49a', solar: '#f1c84b', geothermal: '#c9785a', storage: '#d59be6', other: '#8f8f99',
};
const powerCache = {};
async function fetchPower(c) {
  if (powerCache[c] && Date.now() - powerCache[c].at < 300e3) return powerCache[c].data;
  let data;
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    const m = await import('/__src/sources.js'); // local preview only: same code the Worker runs
    data = await m.getGeneration(c, {});
  } else {
    const r = await fetch(`/api/power?country=${c}`, { cache: 'no-cache' });
    data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  }
  powerCache[c] = { at: Date.now(), data };
  return data;
}
const RES = { PT5M: '5 min', PT15M: '15 min', PT30M: '30 min', PT1H: 'hourly' };
const gw = (mw) => (mw === null || mw === undefined ? '–' : mw >= 1000 ? `${(mw / 1000).toFixed(1)} GW` : `${Math.round(mw)} MW`);
const fmtTime = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
async function livePower(id) {
  const box = document.getElementById('live');
  let d;
  try { d = await fetchPower(id); } catch (e) {
    if (selected !== id || !box.isConnected) return;
    box.innerHTML = `<div class="live-h">Generation and load<em>coming soon</em></div><div class="note">${esc(/key/i.test(e.message) ? 'Live data for this market is being connected.' : 'The source did not answer just now. Try again in a minute.')}</div>`;
    return;
  }
  if (selected !== id || !box.isConnected) return;
  const T = d.t.map(Date.parse);
  const fuels = Object.keys(d.series);
  const n = T.length;
  if (!n) { box.innerHTML = '<div class="note">No recent data.</div>'; return; }
  const LT = d.load ? d.load.t.map(Date.parse) : [];
  const W = 320, H = 170, P = { l: 34, r: 6, t: 8, b: 18 };
  const t0 = Math.min(T[0], LT[0] ?? Infinity), t1 = Math.max(T[n - 1], LT[LT.length - 1] ?? -Infinity);
  const x = (ms) => P.l + ((ms - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const pos = (v) => (v > 0 ? v : 0);
  const stack = T.map((_, i) => { let acc = 0; return fuels.map((f) => (acc += pos(d.series[f][i]))); });
  const maxY = Math.max(...stack.map((s) => s[s.length - 1]), ...(d.load ? d.load.mw : [0])) * 1.05 || 1;
  const y = (v) => P.t + (1 - v / maxY) * (H - P.t - P.b);
  let svg = '';
  const step = maxY > 40000 ? 20000 : maxY > 16000 ? 5000 : maxY > 6000 ? 2000 : maxY > 2500 ? 1000 : 500;
  for (let v = 0; v <= maxY; v += step) svg += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${P.l - 4}" y="${y(v) + 3}" class="ax" text-anchor="end">${v >= 1000 ? v / 1000 : v / 1000}</text>`;
  for (let ms = Math.ceil(t0 / 86400e3) * 86400e3; ms <= t1; ms += 86400e3) svg += `<line x1="${x(ms)}" x2="${x(ms)}" y1="${P.t}" y2="${H - P.b}" class="gl"/><text x="${x(ms)}" y="${H - 5}" class="ax" text-anchor="middle">${new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</text>`;
  fuels.forEach((f, k) => {
    const top = T.map((ms, i) => `${x(ms).toFixed(1)},${y(stack[i][k]).toFixed(1)}`);
    const bot = T.map((ms, i) => `${x(ms).toFixed(1)},${y(k ? stack[i][k - 1] : 0).toFixed(1)}`).reverse();
    svg += `<polygon points="${top.concat(bot).join(' ')}" fill="${FUEL_COLORS[f] || '#888'}"/>`;
  });
  if (d.load) svg += `<polyline points="${LT.map((ms, i) => `${x(ms).toFixed(1)},${y(d.load.mw[i]).toFixed(1)}`).join(' ')}" class="loadline"/>`;
  svg += `<line class="cursor" id="cur" y1="${P.t}" y2="${H - P.b}" x1="-10" x2="-10"/>`;
  const last = n - 1;
  const lastLoad = d.load && d.load.mw.length ? d.load.mw[d.load.mw.length - 1] : null;
  const readout = (i) => {
    const tot = stack[i][stack[i].length - 1];
    const li = LT.length ? LT.reduce((b, ms, j) => (Math.abs(ms - T[i]) < Math.abs(LT[b] - T[i]) ? j : b), 0) : -1;
    const lv = li >= 0 && Math.abs(LT[li] - T[i]) <= 30 * 60e3 ? d.load.mw[li] : null;
    return `<div class="ro-h"><span>${fmtTime(T[i])}</span><span>Generation <b class="num">${gw(tot)}</b>${d.load ? ` · Load <b class="num">${gw(lv)}</b>` : ''}</span></div>
      <div class="mix">${fuels.slice().reverse().filter((f) => d.series[f][i] !== null).map((f) => { const v = d.series[f][i]; return `<div><i style="background:${FUEL_COLORS[f]}"></i>${esc(d.fuels[f])}<span class="num">${gw(v)}</span><span class="num pc">${tot ? Math.round((pos(v) / tot) * 100) : 0}%</span></div>`; }).join('')}</div>`;
  };
  box.innerHTML = `
    <div class="live-h">Generation and load, GW<em>${RES[d.resolution] || d.resolution} · last 48 h</em></div>
    <div class="chartwrap"><svg viewBox="0 0 ${W} ${H}" id="pchart">${svg}</svg></div>
    <div class="readout" id="ro">${readout(last)}</div>
    <div class="note">${d.load ? '<span class="lk"></span>Load' + (d.load.resolution !== d.resolution ? ` (${RES[d.load.resolution] || d.load.resolution})` : '') + '. ' + esc(d.load.note) + ' ' : ''}${esc(d.note || '')}<br>Source: <a href="${esc(d.source.url)}" target="_blank" rel="noopener">${esc(d.source.name)}</a> · ${esc(d.source.licence)} · latest ${fmtTime(T[last])}</div>`;
  const ch = document.getElementById('pchart'), cur = document.getElementById('cur'), ro = document.getElementById('ro');
  const at = (e) => { const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ch.getScreenCTM().inverse()); let i = 0; for (let j = 0; j < n; j++) if (Math.abs(x(T[j]) - pt.x) < Math.abs(x(T[i]) - pt.x)) i = j; return i; };
  ch.addEventListener('pointermove', (e) => { const i = at(e); cur.setAttribute('x1', x(T[i])); cur.setAttribute('x2', x(T[i])); ro.innerHTML = readout(i); });
  ch.addEventListener('pointerleave', () => { cur.setAttribute('x1', -10); cur.setAttribute('x2', -10); ro.innerHTML = readout(last); });
}

/* ---------- sources list ---------- */
document.getElementById('src').innerHTML = Object.values(cov.sources).map((s) =>
  `<div><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="lic">${esc(s.licence)}</span><span class="cr">Credit: ${esc(s.credit)}</span></div>`).join('');
document.getElementById('upd').textContent = new Date(cov.updated + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

paint();
const h = location.hash.slice(1).toUpperCase();
select(h && byId[h] ? h : null);
