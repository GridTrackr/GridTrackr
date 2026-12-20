// Shared helpers for the landing page and the map page. No dependencies.

// Storage fill colour scale: low = warm (scarce), high = cool green (well stocked).
const STOPS = [
  [0, [178, 34, 34]],
  [25, [226, 105, 52]],
  [50, [240, 190, 80]],
  [75, [120, 200, 120]],
  [100, [38, 166, 154]],
];
export function fillColor(pct) {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return 'var(--nodata)';
  const p = Math.max(0, Math.min(100, pct));
  for (let i = 1; i < STOPS.length; i++) {
    const [p1, c1] = STOPS[i];
    const [p0, c0] = STOPS[i - 1];
    if (p <= p1) {
      const t = (p - p0) / (p1 - p0);
      const c = c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
      return `rgb(${c.join(',')})`;
    }
  }
  return `rgb(${STOPS[STOPS.length - 1][1].join(',')})`;
}
export const legendGradient = () =>
  `linear-gradient(90deg, ${STOPS.map(([p, c]) => `rgb(${c.join(',')}) ${p}%`).join(', ')})`;

export async function loadData() {
  const [geo, storage] = await Promise.all([
    fetch('/data/europe-geo.json').then((r) => r.json()),
    fetch('/data/storage.json', { cache: 'no-cache' }).then((r) => r.json()),
  ]);
  return { geo, storage };
}

export const fmt = {
  pct: (v, d = 1) => (v === null || v === undefined ? '–' : `${v.toFixed(d)}%`),
  twh: (v) => (v === null || v === undefined ? '–' : `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} TWh`),
  gwh: (v) => (v === null || v === undefined ? '–' : `${Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-GB') : v.toFixed(1)} GWh/d`),
  pp: (v) => (v === null || v === undefined ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)} pp`),
  date: (s) => (s ? new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–'),
};

const NS = 'http://www.w3.org/2000/svg';
export function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

// Draws the countries into an <svg>. Returns a map of id -> path element.
export function drawMap(svg, geo, storage, { labels = true } = {}) {
  svg.setAttribute('viewBox', `0 0 ${geo.width} ${geo.height}`);
  const root = el('g', { class: 'root' }, svg);
  const paths = {};
  const lbl = el('g', { class: 'labels' });
  for (const c of geo.countries) {
    const d = storage.countries[c.id];
    const cls = ['country', c.context ? 'context' : '', d ? 'has-data' : ''].join(' ').trim();
    const p = el('path', { d: c.d, class: cls, 'data-id': c.id }, root);
    if (!c.context) p.style.fill = fillColor(d ? d.full : null);
    paths[c.id] = p;
    if (labels && d && d.workingGasVolume >= 4) {
      const t = el('text', { x: c.label[0], y: c.label[1], class: 'label' + (d.full < 35 ? ' light' : '') }, lbl);
      t.textContent = `${Math.round(d.full)}%`;
    }
  }
  root.appendChild(lbl);
  return { root, paths };
}

export function sampleBanner(storage) {
  if (!storage.sample) return;
  const b = document.createElement('div');
  b.className = 'sample-banner';
  b.textContent = 'Preview with made-up sample numbers. Real GIE AGSI+ data appears once the daily update has its API key.';
  document.querySelector('.topbar').after(b);
}
