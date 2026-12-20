import { loadData, drawMap, fillColor, legendGradient, fmt, el, sampleBanner } from '/js/common.js';

const { geo, storage } = await loadData();
sampleBanner(storage);
document.getElementById('legend-bar').style.background = legendGradient();

const svg = document.getElementById('map');
const wrap = document.getElementById('map-wrap');
const tip = document.getElementById('tooltip');
const sidebar = document.getElementById('sidebar');
const { root, paths } = drawMap(svg, geo, storage);
let selected = null;

/* ---------------- pan & zoom (viewBox based) ---------------- */
const home = { x: 0, y: 0, w: geo.width, h: geo.height };
let view = { ...home };
const labels = root.querySelector('.labels');
const setView = (v) => {
  view = v;
  svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
  // keep labels roughly the same on-screen size while zooming
  labels.style.fontSize = `${11 * Math.sqrt(v.w / home.w)}px`;
};
function zoomAt(factor, cx, cy) {
  const w = Math.min(home.w * 1.5, Math.max(home.w / 8, view.w / factor));
  const k = w / view.w;
  const h = view.h * k;
  setView({ x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w, h });
}
function toSvg(clientX, clientY) {
  const pt = new DOMPoint(clientX, clientY).matrixTransform(svg.getScreenCTM().inverse());
  return [pt.x, pt.y];
}
svg.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [x, y] = toSvg(e.clientX, e.clientY);
  zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, x, y);
}, { passive: false });

const pointers = new Map();
let dragStart = null, moved = false, pinchDist = null;
svg.addEventListener('pointerdown', (e) => {
  svg.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  dragStart = { cx: e.clientX, cy: e.clientY, view: { ...view } };
  moved = false;
  pinchDist = null;
});
svg.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 2) {
    const [[x1, y1], [x2, y2]] = [...pointers.values()];
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (pinchDist) { const [cx, cy] = toSvg((x1 + x2) / 2, (y1 + y2) / 2); zoomAt(d / pinchDist, cx, cy); }
    pinchDist = d; moved = true;
    return;
  }
  const dx = e.clientX - dragStart.cx, dy = e.clientY - dragStart.cy;
  if (Math.abs(dx) + Math.abs(dy) > 4) { moved = true; svg.classList.add('dragging'); hideTip(); }
  if (moved) {
    const scale = dragStart.view.w / svg.clientWidth;
    const s = Math.max(scale, dragStart.view.h / svg.clientHeight); // preserveAspectRatio meet
    setView({ ...dragStart.view, x: dragStart.view.x - dx * s, y: dragStart.view.y - dy * s });
  }
});
const endPointer = (e) => { pointers.delete(e.pointerId); if (!pointers.size) svg.classList.remove('dragging'); pinchDist = null; };
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
document.getElementById('zoom-in').onclick = () => zoomAt(1.4, view.x + view.w / 2, view.y + view.h / 2);
document.getElementById('zoom-out').onclick = () => zoomAt(1 / 1.4, view.x + view.w / 2, view.y + view.h / 2);
document.getElementById('zoom-reset').onclick = () => setView({ ...home });

/* ---------------- hover & click ---------------- */
function hideTip() { tip.style.display = 'none'; }
root.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || svg.classList.contains('dragging')) return;
  const id = e.target.dataset?.id;
  const c = geo.countries.find((g) => g.id === id);
  if (!c) return hideTip();
  const d = storage.countries[id];
  tip.innerHTML = d
    ? `<b>${d.name}</b><br><span class="num" style="font-size:20px;font-weight:700">${fmt.pct(d.full)}</span> full<br><span class="muted">${fmt.twh(d.gasInStorage)} of ${fmt.twh(d.workingGasVolume)}</span>`
    : `<b>${c.name}</b><br><span class="muted">No storage data</span>`;
  const r = wrap.getBoundingClientRect();
  tip.style.left = `${e.clientX - r.left}px`;
  tip.style.top = `${e.clientY - r.top}px`;
  tip.style.display = 'block';
});
root.addEventListener('pointerleave', hideTip);
root.addEventListener('click', (e) => {
  if (moved) return;
  const id = e.target.dataset?.id;
  if (id && storage.countries[id]) select(id);
  else if (!id) select(null);
});
svg.addEventListener('click', (e) => { if (!moved && e.target === svg) select(null); });

function select(id) {
  if (selected) paths[selected]?.classList.remove('selected');
  selected = id;
  if (id) { paths[id]?.classList.add('selected'); paths[id]?.parentNode.appendChild(paths[id]); root.appendChild(labels); }
  history.replaceState(null, '', id ? `#${id}` : location.pathname);
  render();
  sidebar.scrollTop = 0;
}
window.addEventListener('hashchange', () => select(location.hash.slice(1).toUpperCase() || null));

/* ---------------- sidebar ---------------- */
function sparkline(history) {
  const W = 340, H = 150, P = { l: 28, r: 6, t: 8, b: 18 };
  const s = el('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
  if (!history || history.length < 2) return s;
  const t0 = Date.parse(history[0][0]), t1 = Date.parse(history[history.length - 1][0]);
  const x = (d) => P.l + ((Date.parse(d) - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - v / 100) * (H - P.t - P.b);
  for (const v of [0, 50, 100]) {
    el('line', { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), stroke: '#2a323d', 'stroke-width': 1 }, s);
    const t = el('text', { x: P.l - 4, y: y(v) + 3, 'text-anchor': 'end', class: 'axis' }, s);
    t.textContent = `${v}%`;
  }
  // month ticks
  const months = history.filter(([d]) => d.endsWith('-01')).filter((_, i) => i % 3 === 0);
  for (const [d] of months) {
    const t = el('text', { x: x(d), y: H - 4, 'text-anchor': 'middle', class: 'axis' }, s);
    t.textContent = new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  }
  const pts = history.map(([d, v]) => `${x(d).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = history[history.length - 1];
  el('polygon', { points: `${P.l},${y(0)} ${pts} ${x(last[0])},${y(0)}`, fill: fillColor(last[1]), opacity: 0.15 }, s);
  el('polyline', { points: pts, fill: 'none', stroke: fillColor(last[1]), 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }, s);
  return s;
}

function detail(d, title, extra = '') {
  const yoy = d.fullYearAgo !== null && d.fullYearAgo !== undefined ? d.full - d.fullYearAgo : null;
  const net = d.netWithdrawal;
  const flowLabel = net === null ? 'Net flow' : net > 0 ? 'Net withdrawal' : 'Net injection';
  return `
    ${extra}
    <div class="panel-title"><h2>${title}</h2><span class="muted" style="font-size:13px">${fmt.date(d.gasDay)}</span></div>
    <div>
      <div class="big num">${d.full !== null ? d.full.toFixed(1) : '–'}<small>% full</small></div>
      <div class="gauge"><div style="width:${Math.min(100, d.full || 0)}%;background:${fillColor(d.full)}"></div></div>
    </div>
    <div class="stats">
      <div class="stat"><div class="l">Gas in storage</div><div class="v num">${fmt.twh(d.gasInStorage)}</div></div>
      <div class="stat"><div class="l">Working capacity</div><div class="v num">${fmt.twh(d.workingGasVolume)}</div></div>
      <div class="stat"><div class="l">${flowLabel}</div><div class="v num">${fmt.gwh(net === null ? null : Math.abs(net))}</div></div>
      <div class="stat"><div class="l">vs. a year ago</div><div class="v num ${yoy === null ? '' : yoy >= 0 ? 'up' : 'down'}">${fmt.pp(yoy)}</div></div>
    </div>
    <div class="chart"><p class="section-h">Fill level, last 12 months</p><div class="spark"></div></div>
    ${d.consumptionFull ? `<p class="muted" style="margin:0;font-size:13px">Storage equals <b class="num" style="color:var(--text)">${fmt.pct(d.consumptionFull)}</b> of annual consumption.</p>` : ''}
    ${d.status === 'E' ? '<p class="muted" style="margin:0;font-size:12px">Latest day is an estimate and may be revised.</p>' : ''}`;
}

function ranking() {
  const rows = Object.entries(storage.countries).sort((a, b) => b[1].full - a[1].full);
  return `<div><p class="section-h">Countries by fill level</p><ul class="ranking">${rows
    .map(([id, d]) => `<li><button data-id="${id}" aria-pressed="${id === selected}">
      <span>${d.name}</span>
      <span class="mini"><div style="width:${d.full}%;background:${fillColor(d.full)}"></div></span>
      <span class="pct num">${Math.round(d.full)}%</span></button></li>`)
    .join('')}</ul></div>`;
}

function render() {
  const source = `<p class="source">Source: <a href="https://agsi.gie.eu" rel="noopener">GIE AGSI+</a>. ${storage.sample ? '<b>Sample data, not real.</b> ' : ''}Updated ${new Date(storage.generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.</p>`;
  if (selected && storage.countries[selected]) {
    const d = storage.countries[selected];
    sidebar.innerHTML = detail(d, d.name, '<button class="back" id="back">← All of Europe</button>') + ranking() + source;
    sidebar.querySelector('#back').onclick = () => select(null);
    sidebar.querySelector('.spark').appendChild(sparkline(d.history));
  } else if (storage.eu) {
    sidebar.innerHTML = detail(storage.eu, 'European Union') + ranking() + source;
    sidebar.querySelector('.spark').appendChild(sparkline(storage.eu.history));
  } else {
    sidebar.innerHTML = ranking() + source;
  }
  sidebar.querySelectorAll('.ranking button').forEach((b) => (b.onclick = () => select(b.dataset.id)));
}

const initial = location.hash.slice(1).toUpperCase();
if (initial && storage.countries[initial]) select(initial); else render();
