// The bar at the bottom of the map: which period, which date, and how fine. One setting for the whole page.
const KINDS = { live: 'Live', day: 'Day', week: 'Week', month: 'Month', year: 'Year', all: 'All' };
// Time steps on offer: minutes as numbers, then day, week, month and year.
const STEPS = { live: [5, 15, 30, 60], day: [5, 15, 30, 60], week: [15, 30, 60, 'd'], month: ['d', 'w'], year: ['d', 'w', 'm'], all: ['m', 'y'] };
const FIRST = { live: 5, day: 5, week: 60, month: 'd', year: 'w', all: 'm' };
const LABEL = { 5: ['5m', '5 minutes'], 15: ['15m', '15 minutes'], 30: ['30m', '30 minutes'], 60: ['1h', 'Hourly'], d: ['Daily', 'Daily averages'], w: ['Weekly', 'Weekly averages'], m: ['Monthly', 'Monthly averages'], y: ['Yearly', 'Yearly averages'] };
const EARLIEST = new Date(2018, 0, 1);

const start = (kind, d) => {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  if (kind === 'week') return new Date(y, m, day - ((d.getDay() + 6) % 7)); // weeks start on Monday
  return kind === 'month' ? new Date(y, m, 1) : kind === 'year' ? new Date(y, 0, 1) : new Date(y, m, day);
};
const move = (kind, d, n) => {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  return kind === 'week' ? new Date(y, m, day + 7 * n) : kind === 'month' ? new Date(y, m + n, 1) : kind === 'year' ? new Date(y + n, 0, 1) : new Date(y, m, day + n);
};
const say = (d, o) => d.toLocaleDateString('en-GB', o);
export const nameOf = (kind, d) => {
  if (kind === 'month') return say(d, { month: 'long', year: 'numeric' });
  if (kind === 'year') return String(d.getFullYear());
  if (kind !== 'week') return say(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const e = move('day', d, 6), same = d.getMonth() === e.getMonth();
  return `${say(d, same ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${say(e, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

export function makePeriod(dock, change) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('period')) || {}; } catch {}
  let kind = KINDS[saved.kind] ? saved.kind : 'live', date = new Date();
  const steps = { ...FIRST };
  for (const k of Object.keys(steps)) if (STEPS[k].includes(saved.steps?.[k])) steps[k] = saved.steps[k];

  const seg = (cls, label, items) => `<div class="seg ${cls}" role="group" aria-label="${label}">${items}</div>`;
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const span = () => {
    if (kind === 'live' || kind === 'all') return { kind, step: steps[kind] };
    const a = start(kind, date);
    return { kind, step: steps[kind], from: +a, to: +move(kind, a, 1), name: nameOf(kind, a) };
  };
  function show() {
    const s = span(), dated = Boolean(s.from);
    dock.innerHTML = seg('kind', 'Period', Object.entries(KINDS).map(([k, v]) => `<button data-kind="${k}" aria-pressed="${k === kind}">${v}</button>`).join(''))
      + (dated ? `<div class="date"><button data-move="-1" aria-label="Earlier"${s.from <= +EARLIEST ? ' disabled' : ''}>‹</button>
        <label><span>${s.name}</span><input type="date" aria-label="Pick a date" min="${iso(EARLIEST)}" max="${iso(new Date())}" value="${iso(date)}"></label>
        <button data-move="1" aria-label="Later"${s.to > Date.now() ? ' disabled' : ''}>›</button></div>` : '')
      + seg('step', 'Time step', STEPS[kind].map((k) => `<button data-step="${k}" title="${LABEL[k][1]}" aria-pressed="${k === steps[kind]}">${LABEL[k][0]}</button>`).join(''));
  }
  const set = (sel) => {
    try { localStorage.setItem('period', JSON.stringify({ kind, steps })); } catch {}
    show();
    if (sel) dock.querySelector(sel)?.focus({ preventScroll: true }); // the bar was redrawn: keep the keyboard where it was
    change(span());
  };
  const clamp = (d) => new Date(Math.min(Date.now(), Math.max(+EARLIEST, +d)));
  dock.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) { const i = e.target.closest('label')?.querySelector('input'); if (i) { try { i.showPicker(); } catch {} } return; }
    if (b.dataset.kind) { kind = b.dataset.kind; set(`[data-kind="${kind}"]`); }
    else if (b.dataset.step) { steps[kind] = +b.dataset.step || b.dataset.step; set(`[data-step="${b.dataset.step}"]`); }
    else if (b.dataset.move) { date = clamp(move(kind, start(kind, date), +b.dataset.move)); set(`[data-move="${b.dataset.move}"]`); }
  });
  dock.addEventListener('change', (e) => {
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (!y) return;
    date = clamp(new Date(y, m - 1, d)); set('.date input');
  });
  show();
  return span;
}

// Average a series into the chosen step. Returns bins with a start and an end; never finer than the source.
const MIN = { PT3M: 3, PT5M: 5, PT15M: 15, PT30M: 30, PT1H: 60 };
export const native = (res) => (res === 'P1D' ? 'd' : MIN[res]);
export function bins(t, cols, res, step) {
  const own = native(res), fixed = typeof step === 'number';
  if (step === own || (fixed && own >= step)) return { t, end: t.map((x) => (own === 'd' ? +move('day', new Date(x), 1) : x + own * 60e3)), cols, step: own };
  const kind = { d: 'day', w: 'week', m: 'month', y: 'year' }[step], groups = new Map();
  t.forEach((ms, i) => { const k = fixed ? Math.floor(ms / (step * 60e3)) * step * 60e3 : +start(kind, new Date(ms)); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const keys = [...groups.keys()].sort((a, b) => a - b);
  if (fixed) { // leave out steps that have only just begun
    const full = (k) => groups.get(k).length >= step / own;
    while (keys.length > 1 && !full(keys[0])) keys.shift();
    while (keys.length > 1 && !full(keys[keys.length - 1])) keys.pop();
  }
  const mean = (v, idx) => { let s = 0, n = 0; for (const i of idx) if (v[i] != null) { s += v[i]; n++; } return n ? s / n : null; };
  return { t: keys, end: keys.map((k) => (fixed ? k + step * 60e3 : +move(kind, new Date(k), 1))), cols: cols.map((v) => keys.map((k) => mean(v, groups.get(k)))), step };
}
