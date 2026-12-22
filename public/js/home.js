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
    ${section('power', id)}
    ${section('gas', id)}
    <p class="hint">Every series keeps its source and licence in the API.</p>`;
  document.getElementById('back').onclick = () => select(null);
}
function select(id) {
  if (selected) paths[selected]?.classList.remove('sel');
  selected = id && byId[id] ? id : null;
  if (selected) { const p = paths[selected]; p.classList.add('sel'); root.appendChild(p); detail(selected); }
  else overview();
  history.replaceState(null, '', selected && selected.length === 2 ? `#${selected}` : location.pathname);
  panel.scrollTop = 0;
}

/* ---------- sources list ---------- */
document.getElementById('src').innerHTML = Object.values(cov.sources).map((s) =>
  `<div><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="lic">${esc(s.licence)}</span><span class="cr">Credit: ${esc(s.credit)}</span></div>`).join('');
document.getElementById('upd').textContent = new Date(cov.updated + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

paint();
const h = location.hash.slice(1).toUpperCase();
select(h && byId[h] ? h : null);
