// Generation and load for a zone or country, over any period. Shared by the map page and the front page map.
import { get, countries, zonesOf } from '/js/coverage.js';

export const FUELS = {
  nuclear: 'Nuclear', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil', thermal: 'Mixed fuels', biomass: 'Biomass', hydro: 'Hydro',
  pumped_storage: 'Pumped storage', wind_onshore: 'Wind onshore', wind_offshore: 'Wind offshore', wind: 'Wind', solar: 'Solar', geothermal: 'Geothermal',
  storage: 'Batteries', waste: 'Waste', oil_shale: 'Oil shale', renewable: 'Renewables', other: 'Other', rest: 'All other sources', total: 'All sources together',
};
// Where the operator gives one figure for everything it burns and no official split exists: what is in it.
const LUMPED = { CN: 'Coal, gas and other', JP: 'Gas, coal and oil', BB: 'Fossil fuels', 'CA-PE': 'Fossil fuels', AX: 'Fossil fuels' };
// est: from yearly or monthly statistics, which count hard coal and lignite together. In China those name coal and biomass, and this is what is left.
export const nameFuel = (id, f, est) => (f === 'thermal' ? (est && id === 'CN' ? 'Gas, oil and waste heat' : LUMPED[id]) || 'Mixed fuels' : est && f === 'coal' ? 'Coal' : FUELS[f] || f);
const HOUR = 3600e3, DAY = 24 * HOUR;
const css = getComputedStyle(document.documentElement);
export const colorOf = (fuel) => css.getPropertyValue(`--f-${fuel}`).trim() || css.getPropertyValue('--f-other').trim();

const cache = new Map(); // key -> { at, p }
const keep = (key, ms, load) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.p;
  const p = load();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
};
const local = ['localhost', '127.0.0.1'].includes(location.hostname);

// The newest readings can come in before all their fuels have, which would make the total far too low: they are left out until they are complete.
// Goes back an hour at most, so a fuel that a source has stopped sending does not hold up the rest.
export function complete(d) {
  const fuels = Object.entries(d.series).filter(([f]) => f !== 'total').map(([, v]) => v), n = d.t.length;
  const count = (i) => fuels.filter((v) => v[i] != null).length;
  let from = n - 1;
  while (from > 0 && d.t[from - 1] >= d.t[n - 1] - HOUR) from--;
  const most = Math.max(0, ...d.t.slice(Math.max(0, from)).map((_, k) => count(Math.max(0, from) + k)));
  let z = n;
  while (z - 1 > from && count(z - 1) > 0 && count(z - 1) < most) z--; // none at all is a total without fuels, which does count
  // A source that makes up a tenth or more, and was there a day earlier, may be further behind than that: without it the total would be wrong. Two sources joined together may name them differently.
  if (!d.source?.name.includes(' + ')) {
    const at = new Map(d.t.map((x, i) => [+new Date(x), i])), mean = (v) => { const x = v.filter((y) => y != null); return x.length ? x.reduce((a, y) => a + Math.max(0, y), 0) / x.length : 0; };
    const means = fuels.map(mean), all = means.reduce((a, x) => a + x, 0), big = fuels.filter((_, k) => means[k] >= all / 10);
    const lacks = (i) => big.some((v) => v[i] == null && v[at.get(+new Date(d.t[i]) - DAY)] != null);
    while (z > 1 && lacks(z - 1)) z--;
  }
  return z === n ? d : { ...d, t: d.t.slice(0, z), series: Object.fromEntries(Object.entries(d.series).map(([f, v]) => [f, v.slice(0, z)])) };
}

// Minutes: straight from the grid operator, by way of our Worker. period is { from, to } in ms, or null for the last 48 hours.
function minutes(id, total, period) {
  const recent = !period || period.to > Date.now() - DAY;
  const key = `${total ? 'country' : 'zone'}=${id}${period ? `&from=${period.from}&to=${period.to}` : ''}`;
  let refreshing = false;
  return keep(key, recent ? 280e3 : Infinity, async () => {
    let d;
    const keyed = local && (period || id !== 'US-NY') && ['FI', 'US', 'BR', 'TW', 'LT', 'RO', 'BA', 'MD', 'IT', 'RE', 'GP', 'GF', 'MQ', 'COR', 'HR', 'GE', 'AX', 'EC', 'PA', 'NI', 'TR', 'LK', 'XK', 'MX', 'PR'].includes(id.split('-')[0]); // their keys or stored data are only on the live site
    if (local && !keyed) {
      globalThis.GT_DEV_PROXY = true;
      const m = await import('/__src/sources.js'); // local preview only: the same code the Worker runs
      d = await (total ? m.getCountry : m.getPower)(id, { GT: { get: async (k) => (await fetch(`/__kv/${encodeURIComponent(k)}`)).json() } }, period || undefined);
    } else {
      const q = new URLSearchParams({ [total ? 'country' : 'zone']: id, ...(period && { from: new Date(period.from).toISOString(), to: new Date(period.to).toISOString() }) });
      const r = await fetch(`${keyed ? 'https://gridtrackr.com' : ''}/api/power?${q}`, { cache: 'no-cache' });
      d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      refreshing = r.headers.has('x-refreshing');
      if (refreshing) setTimeout(() => cache.delete(key), 8e3); // newer readings are on their way
    }
    d = { ...d, refreshing, t: d.t.map(Date.parse), load: d.load && { ...d.load, t: d.load.t.map(Date.parse) }, load_forecast: d.load_forecast && { ...d.load_forecast, t: d.load_forecast.t.map(Date.parse) } };
    return recent ? complete(d) : d;
  });
}

// Days: averages prepared once a day (scripts/history.py), one file per zone. period is { from, to } as local midnights.
const utcDay = (ms) => { const d = new Date(ms); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };
const midnight = (day) => { const d = new Date(day * DAY); return +new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
async function days(id, total, period) {
  const zs = total && !countries[id].whole ? zonesOf(id) : [id];
  if (!zs.length || countries[zs[0].split('-')[0]]?.soon) throw new Error('not set up');
  const files = await Promise.all(zs.map((z) => keep(`day:${z}`, 6 * HOUR, async () => { const f = await get(`/data/history/${z}.json`, { cache: 'no-cache' }); return { ...f, first: Date.parse(f.first) / DAY }; })));
  const from = Math.max(period ? utcDay(period.from) : -Infinity, ...files.map((f) => f.first));
  const to = Math.min(period ? utcDay(period.to) : Infinity, ...files.map((f) => f.first + f.load.length));
  const list = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
  // A country is the sum of its own zones; a day one of them is missing is left out rather than shown too low.
  const has = (f, d) => (Object.keys(f.series).length ? Object.values(f.series) : [f.load]).some((v) => v[d - f.first] != null); // some places have load only
  let ok = list.filter((d) => files.every((f) => has(f, d)));
  const sum = (d, pick) => { let s = null; for (const f of files) { const v = pick(f)?.[d - f.first]; if (v != null) s = (s ?? 0) + v; } return s; };
  const names = Object.keys(FUELS).filter((k) => files.some((f) => f.series[k]));
  const series = Object.fromEntries(names.map((k) => [k, ok.map((d) => sum(d, (f) => f.series[k]))]).filter(([, v]) => v.some((x) => x != null)));
  const l = list.filter((d) => files.every((f) => f.load[d - f.first] != null)); // the load can go on for longer than the fuels
  if (!ok.length) ok = l;
  return { t: ok.map(midnight), series, resolution: 'P1D', load: { t: l.map(midnight), mw: l.map((d) => sum(d, (f) => f.load)), resolution: 'P1D' } };
}

// Places without live figures: countries[id].step says what they have, 'day', 'month' or 'quarter'. Months and quarters are in public/data/monthly, in MWh.
// Under Live they show the newest stretch there is (d.span says which), and shorter periods than their own step say so.
const EVERY = { month: 1, quarter: 3 }, NEWEST = { day: 30, month: 12, quarter: 4 };
async function slow(id, span, step) {
  const only = { day: '', month: 'Monthly figures only', quarter: 'Quarterly figures only' }[step], none = () => Object.assign(new Error('answered 404'), { only });
  const month = (ms) => { const d = new Date(ms); return d.getFullYear() * 12 + d.getMonth(); }, begin = (m) => +new Date(Math.floor(m / 12), m % 12, 1);
  const name = (a, b, o) => `${new Date(a).toLocaleDateString('en-GB', o)} – ${new Date(b).toLocaleDateString('en-GB', o)}`;
  if (step === 'day') {
    const all = await days(id, false, null), last = Math.max(all.t.at(-1), all.load.t.at(-1) || 0);
    if (span.kind !== 'live') { if (span.from > last) throw Object.assign(none(), { only: 'Not published yet' }); return span.kind === 'all' ? all : days(id, false, span); }
    const from = midnight(utcDay(last) - NEWEST.day + 1), to = midnight(utcDay(last) + 1);
    return { ...(await days(id, false, { from, to })), span: { kind: 'newest', from, to, name: name(from, last, { day: 'numeric', month: 'short', year: 'numeric' }) } };
  }
  const n = EVERY[step];
  if (['day', 'week'].includes(span.kind) || (step === 'quarter' && span.kind === 'month')) throw none();
  const f = await keep(`month:${id}`, 6 * HOUR, () => get(`/data/monthly/${id}.json`, { cache: 'no-cache' })), [y, m] = f.first.split('-');
  const first = Number(y) * 12 + (step === 'quarter' ? (Number(m.slice(1)) - 1) * 3 : Number(m) - 1), cols = Object.values(f.series), len = (cols[0] || f.load).length;
  const gen = (i) => cols.some((v) => v[i] != null), use = (i) => f.load?.[i] != null, all = Array.from({ length: len }, (_, i) => i), at = (i) => begin(first + i * n);
  let a = 0, z = len, shown;
  if (span.kind === 'live') { z = all.findLast((i) => gen(i) || use(i)) + 1; a = Math.max(0, z - NEWEST[step]); shown = { kind: 'newest', from: at(a), to: at(z), name: name(at(a), at(z) - 1, { month: 'short', year: 'numeric' }) }; }
  else if (span.kind !== 'all') { a = Math.max(0, Math.ceil((month(span.from) - first) / n)); z = Math.min(len, Math.ceil((month(span.to) - first) / n)); }
  const cut = all.slice(a, Math.max(a, z)), mw = (v, i) => (v[i] == null ? null : (v[i] * HOUR) / (at(i + 1) - at(i))), res = step === 'month' ? 'P1M' : 'P3M', l = cut.filter(use);
  const g = cut.filter(gen), t = g.length ? g : l;
  const newest = all.findLast((i) => gen(i) || use(i));
  if (!t.length) throw Object.assign(none(), { only: span.from >= at(newest + 1) ? 'Not published yet' : '' });
  const own = { t: t.map(at), series: g.length ? Object.fromEntries(Object.keys(FUELS).filter((k) => f.series[k] && t.some((i) => f.series[k][i] != null)).map((k) => [k, t.map((i) => mw(f.series[k], i))])) : {}, resolution: res };
  return { ...own, ...(f.quarters && byQuarter(f.quarters, first, a, z, f.series.total, begin, own)), load: { t: l.map(at), mw: l.map((i) => mw(f.load, i)), resolution: res }, ...(shown && { span: shown }) };
}

// Some sources have the fuels per quarter only, beside monthly totals. Then the whole quarters of the period come first, by fuel or as a total where they have no split,
// and the months stay at hand as d.finer. a and z: the months shown, counted from the first one there is, which is month number "first".
function byQuarter(q, first, a, z, months, begin, own) {
  const q0 = Number(q.first.slice(0, 4)) * 12 + (Number(q.first.at(-1)) - 1) * 3, fuels = Object.keys(FUELS).filter((k) => q.series[k]);
  const list = Array.from({ length: Math.max(0, z - a) }, (_, i) => first + a + i).filter((m) => m % 3 === 0 && m + 3 <= first + z);
  const part = (f, m) => q.series[f][(m - q0) / 3] ?? null, has = (m) => fuels.some((f) => part(f, m) != null);
  const whole = (m) => { const v = months.slice(m - first, m - first + 3); return v.every((x) => x != null) ? v.reduce((s, x) => s + x, 0) : null; };
  const kept = list.filter((m) => has(m) || whole(m) != null), mw = (v, m) => (v == null ? null : (v * HOUR) / (begin(m + 3) - begin(m)));
  if (!kept.some(has)) return null; // months only
  const rows = [...fuels.map((f) => [f, kept.map((m) => mw(part(f, m), m))]), ['total', kept.map((m) => (has(m) ? null : mw(whole(m), m)))]];
  return { t: kept.map(begin), series: Object.fromEntries(rows.filter(([, v]) => v.some((x) => x != null))), resolution: 'P3M', finer: own };
}

// span: { kind: 'live' | 'day' | 'week' | 'month' | 'year' | 'all', from, to }
export function power(id, total, span) {
  if (countries[id]?.step) return slow(id, span, countries[id].step).then((d) => spread(d, id));
  if (span.kind === 'live') return minutes(id, total, null).then((d) => spread(d, id));
  if (span.kind === 'day' || span.kind === 'week') return minutes(id, total, { from: span.from, to: span.to }).then((d) => spread(d, id));
  return days(id, total, span.kind === 'all' ? null : span).then((d) => spread(d, id));
}

let mixes = null;
const mix = () => (mixes ||= get('/data/fuels.json?v=6').catch((e) => { mixes = null; throw e; }));
// Operators that give much of their generation as one figure: it is shared out over its fuels in the proportions the EU's statistics have for the country,
// month by month ({ fuel: name there }; China's from its electricity council, year by year), or those of the latest twelve months (or year) where a month is not out yet. d.est names the fuels that come from this.
const ALL6 = { gas: 'gas', coal: 'coal', oil: 'oil', biomass: 'biomass', waste: 'waste', hydro: 'hydro' };
const FIVE = { coal: 'coal', gas: 'gas', oil: 'oil', biomass: 'biomass', waste: 'waste' };
const LUMP = { ...Object.fromEntries(['BG', 'DK', 'FI', 'IT', 'LT', 'SE', 'SI'].map((c) => [c, { thermal: FIVE }])),
  CZ: { thermal: { coal: 'coal', oil: 'oil', biomass: 'biomass', waste: 'waste' } }, CY: { thermal: { oil: 'oil', gas: 'gas' } }, LV: { thermal: { gas: 'gas' } }, // Czech gas has its own figure; Latvia's thermal plants burn gas
  BR: { thermal: { ...FIVE, nuclear: 'nuclear', other: 'other' } }, NO: { thermal: { ...FIVE, other: 'other', yearly: true } },
  IE: { rest: ALL6 }, HR: { rest: ALL6 }, BA: { total: { lignite: 'coal', hydro: 'hydro', wind: 'wind', solar: 'solar', biomass: 'biomass' } },
  CN: { thermal: { coal: 'coal', biomass: 'biomass', thermal: 'rest', yearly: true } },
  EE: { renewable: { wind: 'wind', biomass: 'biomass', solar: 'solar', hydro: 'hydro' }, rest: { oil_shale: 'oil_shale', gas: 'gas', oil: 'oil', waste: 'waste', yearly: true } } };
async function spread(d, id) {
  const lumps = Object.entries(LUMP[id] || {}).filter(([f]) => d.series[f]), known = lumps.length && (await mix().catch(() => null));
  if (!known) return d;
  const series = { ...d.series }, est = new Set();
  for (const [lump, { yearly, ...names }] of lumps) {
    const all = known[yearly ? 'yearly' : 'countries'][id];
    if (!all) continue;
    const whole = series[lump], out = Object.keys(all).sort(), n = yearly ? 1 : 12, shares = {};
    const fuels = Object.keys(names).filter((f) => f !== 'solar' || d.resolution === 'P1D'); // a month's share says nothing about solar at a given hour
    const of = (m) => (shares[m] ||= (() => {
      const from = all[m] ? [m] : m < out[0] ? out.slice(0, n) : out.slice(-n), v = fuels.map((f) => from.reduce((a, k) => a + (all[k][names[f]] || 0), 0)), sum = v.reduce((a, x) => a + x, 0);
      return v.map((x) => x / sum);
    })());
    const when = d.t.map((ms) => { const t = new Date(ms); return yearly ? `${t.getFullYear()}` : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`; }), size = (v) => v.reduce((a, x) => a + (x || 0), 0);
    delete series[lump];
    const split = fuels.map((f, k) => [f, whole.map((x, i) => (x == null ? null : x * of(when[i])[k]))]), kept = split.filter(([, v]) => size(v) > 0.005 * size(whole));
    if (!kept.length) kept.push(split[0]);
    const sums = whole.map((_, i) => kept.reduce((a, [, v]) => a + (v[i] || 0), 0)); // the smallest are left out, and the rest make up the whole
    kept.forEach(([f, v], k) => {
      const own = v.map((x, i) => (x == null ? null : sums[i] ? (x * whole[i]) / sums[i] : k ? 0 : whole[i]));
      series[f] = series[f] ? series[f].map((x, i) => (x == null ? own[i] : x + (own[i] || 0))) : own;
      est.add(f);
    });
  }
  return { ...d, series: Object.fromEntries(Object.keys(FUELS).filter((f) => series[f]).map((f) => [f, series[f]])), est: [...est], estFrom: { BR: 'ONS', CN: ['CEC', 'NEA'] }[id] || 'Eurostat' };
}

// What each operator counts as "other", from the names it gives its own groups. Shown when the row is pointed at.
export const OTHER = { NZ: 'Live: factories that make heat and power together', SE: 'Live: solar and heat and power plants', TR: 'Waste heat', LV: 'Small plants, solar included', EC: 'Wind, solar, biomass and biogas', GT: 'Plants that burn both biomass and coal', AU: 'Energy from waste', CY: 'Small plants that also run at night, such as biogas', DE: 'Small conventional and small renewable groups', LU: 'Small conventional and small renewable groups', BE: 'Waste and other plants', CZ: "Alternative sources and factories' own plants", FI: 'Reserve plants and an estimate for small plants',
  HU: 'Waste, other renewables and other plants', PL: 'What PSE calls other and other renewable', IT: 'Power used on site by its producers' };
// The largest source, by the same rule as the list on the map page: every row for itself, the newest reading when live, otherwise the whole period.
export function dominant(d, live) {
  const rows = Object.entries(d.series), split = rows.filter(([f]) => f !== 'total'), size = (v) => v.reduce((a, x) => a + Math.max(0, x || 0), 0);
  let i = live ? d.t.length - 1 : -1;
  while (i > 0 && !split.some(([, v]) => v[i] != null)) i--; // the newest hours may be a total only
  const sums = (split.some(([, v]) => size(v)) ? split : rows).map(([f, v]) => [f, i >= 0 ? Math.max(0, v[i] || 0) : size(v)]);
  const [fuel, v] = sums.reduce((a, b) => (b[1] > a[1] ? b : a), ['other', 0]);
  return v ? { fuel, color: colorOf(fuel) } : null;
}
