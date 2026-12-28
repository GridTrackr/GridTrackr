// The bar at the bottom of the map: which period, and a strip of dates to glide through. One setting for the whole page.
const KINDS = { live: 'Live', day: 'Day', week: 'Week', month: 'Month', year: 'Year', all: 'All' };
// Time steps on offer: minutes as numbers, then day, week, month and year.
const STEPS = { live: [5, 15, 30, 60], day: [5, 15, 30, 60], week: [15, 30, 60, 'd'], month: ['d', 'w'], year: ['d', 'w', 'm'], all: ['m', 'y'] };
const FIRST = { live: 5, day: 5, week: 60, month: 'd', year: 'w', all: 'm' };
const LABEL = { 60: 'Hourly', d: 'Daily', w: 'Weekly', m: 'Monthly', q: 'Quarterly', y: 'Yearly' };
const RANK = { d: 0, w: 1, m: 2, q: 3, y: 4 };
const EARLIEST = new Date(2018, 0, 1);
const NOW = { day: 'Today', week: 'This week', month: 'This month', year: 'This year' };

const start = (kind, d) => {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  if (kind === 'week') return new Date(y, m, day - ((d.getDay() + 6) % 7)); // weeks start on Monday
  return kind === 'month' ? new Date(y, m, 1) : kind === 'quarter' ? new Date(y, m - (m % 3), 1) : kind === 'year' ? new Date(y, 0, 1) : new Date(y, m, day);
};
const move = (kind, d, n) => {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  return kind === 'week' ? new Date(y, m, day + 7 * n) : kind === 'month' ? new Date(y, m + n, 1) : kind === 'quarter' ? new Date(y, m + 3 * n, 1) : kind === 'year' ? new Date(y + n, 0, 1) : new Date(y, m, day + n);
};
const say = (d, o) => d.toLocaleDateString('en-GB', o);
export const nameOf = (kind, d) => {
  if (kind === 'month') return say(d, { month: 'long', year: 'numeric' });
  if (kind === 'quarter') return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
  if (kind === 'year') return String(d.getFullYear());
  if (kind !== 'week') return say(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const e = move('day', d, 6), same = d.getMonth() === e.getMonth();
  return `${say(d, same ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${say(e, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

// The strip under the buttons holds every day, week, month or year since 2018, side by side.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WIDTH = { day: 92, week: 156, month: 84, year: 68 };
const place = (kind, d) => { // how many steps from the first one
  const a = start(kind, EARLIEST), b = start(kind, d);
  if (kind === 'year') return b.getFullYear() - a.getFullYear();
  if (kind === 'month') return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
  return Math.round((b - a) / 86400e3 / (kind === 'week' ? 7 : 1));
};
const short = (kind, d) => {
  const y = d.getFullYear(), then = y === new Date().getFullYear() ? '' : ` ${y}`;
  if (kind === 'year') return String(y);
  if (kind === 'month') return `${MON[d.getMonth()]} ${y}`;
  if (kind === 'day') return `${then ? '' : `${WD[d.getDay()]} `}${d.getDate()} ${MON[d.getMonth()]}${then}`;
  const e = move('day', d, 6);
  return `${d.getDate()}${d.getMonth() === e.getMonth() ? '' : ` ${MON[d.getMonth()]}`} – ${e.getDate()} ${MON[e.getMonth()]}${then}`;
};

export function makePeriod(dock, change) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('period')) || {}; } catch {}
  let kind = KINDS[saved.kind] ? saved.kind : 'live', date = new Date(), strip = null, timer = 0;
  const steps = { ...FIRST };
  for (const k of Object.keys(steps)) if (STEPS[k].includes(saved.steps?.[k])) steps[k] = saved.steps[k];

  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const clamp = (d) => new Date(Math.min(Date.now(), Math.max(+EARLIEST, +d)));
  const span = () => {
    if (kind === 'live' || kind === 'all') return { kind, step: steps[kind] };
    const a = start(kind, date);
    return { kind, step: steps[kind], from: +a, to: +move(kind, a, 1), name: nameOf(kind, a) };
  };
  const tell = () => { try { localStorage.setItem('period', JSON.stringify({ kind, steps })); } catch {} change(span()); };
  const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const go = (i, behavior = smooth) => strip.scrollTo({ left: i * WIDTH[kind], behavior });
  const mark = (i) => {
    if (strip.children[i]?.className === 'on') return;
    strip.querySelector('.on')?.removeAttribute('class');
    strip.children[i].className = 'on';
    dock.querySelector('.jump').setAttribute('aria-disabled', i === strip.children.length - 1); // already there
    strip.setAttribute('aria-valuenow', i); strip.setAttribute('aria-valuetext', nameOf(kind, move(kind, start(kind, EARLIEST), i)));
  };
  function show() {
    clearTimeout(timer);
    dock.innerHTML = `<div class="seg kind" role="group" aria-label="Period">${Object.entries(KINDS).map(([k, v]) => `<button data-kind="${k}" aria-pressed="${k === kind}">${k === 'live' ? '<i class="dot"></i>' : ''}${v}</button>`).join('')}</div>`;
    strip = null;
    if (!WIDTH[kind]) return;
    const n = place(kind, new Date()) + 1, first = start(kind, EARLIEST);
    dock.insertAdjacentHTML('beforeend', `<div class="glide"><div class="strip" style="--w:${WIDTH[kind]}px" role="slider" tabindex="0" aria-label="Date" aria-valuemin="0" aria-valuemax="${n - 1}">${Array.from({ length: n }, (_, i) => `<span>${short(kind, move(kind, first, i))}</span>`).join('')}</div>
      <button class="jump">${NOW[kind]}</button>
      <label class="cal" title="Pick a date"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2v3M10.5 2v3"/></svg><input type="date" aria-label="Pick a date" min="${iso(EARLIEST)}" max="${iso(new Date())}" value="${iso(date)}"></label></div>`);
    strip = dock.querySelector('.strip');
    const at = place(kind, date);
    mark(at); go(at, 'instant');
    glide(n);
  }
  function glide(n) {
    const el = strip, w = WIDTH[kind], now = () => Math.max(0, Math.min(n - 1, Math.round(el.scrollLeft / w)));
    el.addEventListener('scroll', () => {
      if (strip !== el) return; // another period was picked while it was still gliding
      mark(now());
      clearTimeout(timer);
      timer = setTimeout(() => { // it has come to rest
        const i = now();
        if (i === place(kind, date)) return;
        date = clamp(move(kind, start(kind, EARLIEST), i));
        dock.querySelector('.cal input').value = iso(date);
        tell();
      }, 200);
    }, { passive: true });
    el.addEventListener('keydown', (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); go(Math.max(0, Math.min(n - 1, now() + by))); } });
    let held = null; // a mouse drags it; a finger scrolls it by itself
    el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && !e.button) { held = { x: e.clientX, left: el.scrollLeft, far: 0 }; el.setPointerCapture(e.pointerId); } });
    el.addEventListener('pointermove', (e) => { if (!held) return; held.far = Math.max(held.far, Math.abs(e.clientX - held.x)); if (held.far > 3) { el.classList.add('held'); el.scrollLeft = held.left - (e.clientX - held.x); } });
    const drop = () => { if (held?.far > 3) { const i = now(); el.classList.remove('held'); go(i); } held = held?.far > 3 ? null : held; };
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    el.addEventListener('click', (e) => { // a tap beside the middle goes there
      if (e.pointerType === 'mouse' && !held) return; // the end of a drag
      held = null;
      const b = el.getBoundingClientRect();
      go(Math.max(0, Math.min(n - 1, now() + Math.round((e.clientX - b.left - b.width / 2) / w))));
    });
  }
  dock.addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (b) { kind = b.dataset.kind; show(); dock.querySelector(`[data-kind="${kind}"]`).focus({ preventScroll: true }); tell(); return; }
    if (e.target.closest('.jump:not([aria-disabled=true])')) { date = new Date(); show(); dock.querySelector('.jump').focus({ preventScroll: true }); tell(); return; }
    if (e.target.closest('.cal')) try { dock.querySelector('.cal input').showPicker(); } catch {}
  });
  dock.addEventListener('change', (e) => {
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (!y) return;
    date = clamp(new Date(y, m - 1, d));
    const i = place(kind, date);
    mark(i); go(i, 'instant'); tell();
  });
  show();
  // The time step has its own menu beside the charts. It is kept for each kind of period.
  // own: the step of the data on the page, in minutes, or d, m or q. Only that step and whole multiples of it are offered.
  // both: the data has quarters by fuel and months without; the quarters come first, and what is picked there is kept apart.
  let two = 'q';
  const offered = (own, both) => {
    if (both) return kind === 'all' ? ['q', 'm', 'y'] : ['q', 'm'];
    if (typeof own !== 'number') { const on = STEPS[kind].filter((k) => RANK[k] >= RANK[own]); return !on.length || (own === 'q' && !on.includes('q')) ? [own, ...on] : on; }
    const on = STEPS[kind].filter((k) => typeof k !== 'number' || (k >= own && k % own === 0));
    return typeof own === 'number' && ['live', 'day'].includes(kind) && !on.includes(own) ? [own, ...on] : on;
  };
  span.step = (own, both) => { const on = offered(own, both); if (both) return on.includes(two) ? two : 'q'; return on.includes(steps[kind]) ? steps[kind] : on[0]; };
  span.menu = (own, both) => offered(own, both).map((k) => `<option value="${k}"${k === span.step(own, both) ? ' selected' : ''}>${LABEL[k] || `${k} min`}</option>`).join('');
  span.pick = (v, both) => { if (both) two = v; else steps[kind] = +v || v; tell(); };
  return span;
}

// Readings in MW added up to energy in MWh. Also says how many hours and readings that covers.
const LONG = { d: 'day', m: 'month', q: 'quarter' };
export const hours = (ms, own) => (LONG[own] ? (+move(LONG[own], new Date(ms), 1) - ms) / 3600e3 : own / 60);
export function total(t, cols, res, idx = t.map((_, i) => i)) {
  const own = native(res), h = idx.map((i) => hours(t[i], own));
  return {
    cols: cols.map((v) => idx.reduce((s, i, k) => (v[i] == null ? s : (s ?? 0) + Math.max(0, v[i]) * h[k]), null)),
    hours: h.reduce((a, b) => a + b, 0), n: idx.length,
  };
}

// A series in the chosen step, never finer than the source: average MW for steps in minutes, total MWh for days and longer.
// Returns bins with a start and an end.
const MIN = { PT3M: 3, PT5M: 5, PT10M: 10, PT15M: 15, PT30M: 30, PT1H: 60 };
export const native = (res) => ({ P1D: 'd', P1M: 'm', P3M: 'q' }[res] || MIN[res]);
export function bins(t, cols, res, step) {
  const own = native(res), fixed = typeof step === 'number';
  if (fixed && own >= step) return { t, end: t.map((x) => x + own * 60e3), cols, step: own };
  const kind = { d: 'day', w: 'week', m: 'month', q: 'quarter', y: 'year' }[step], groups = new Map();
  t.forEach((ms, i) => { const k = fixed ? Math.floor(ms / (step * 60e3)) * step * 60e3 : +start(kind, new Date(ms)); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const keys = [...groups.keys()].sort((a, b) => a - b);
  if (fixed) { // leave out steps that have only just begun
    const full = (k) => groups.get(k).length >= step / own;
    while (keys.length > 1 && !full(keys[0])) keys.shift();
    while (keys.length > 1 && !full(keys[keys.length - 1])) keys.pop();
  }
  if (!fixed) {
    const sums = keys.map((k) => total(t, cols, res, groups.get(k)));
    return { t: keys, end: keys.map((k) => +move(kind, new Date(k), 1)), cols: cols.map((_, c) => sums.map((s) => s.cols[c])), step, sums };
  }
  const mean = (v, idx) => { let s = 0, n = 0; for (const i of idx) if (v[i] != null) { s += v[i]; n++; } return n ? s / n : null; };
  return { t: keys, end: keys.map((k) => k + step * 60e3), cols: cols.map((v) => keys.map((k) => mean(v, groups.get(k)))), step };
}
