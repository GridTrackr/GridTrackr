// Generation and load for a zone or country, over any period. Shared by the map page and the front page map.
import { get, countries, zonesOf } from '/js/coverage.js?v=3';
import { FUELS, nameFuel, mixed, sole, apart, spread, joinDays } from '/js/fuels.js?v=8';
export { FUELS, nameFuel };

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
  const fuels = Object.entries({ ...Object.fromEntries(Object.entries(d.series).filter(([f]) => !d.measured || !d.est.includes(f))), ...d.measured }).filter(([f]) => f !== 'total').map(([, v]) => v), n = d.t.length; // as published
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
    const lacks = (i) => d.series.total?.[i] == null && big.some((v) => v[i] == null && v[at.get(+new Date(d.t[i]) - DAY)] != null);
    while (z > 1 && lacks(z - 1)) z--;
  }
  const cut = (s) => Object.fromEntries(Object.entries(s).map(([f, v]) => [f, v.slice(0, z)]));
  return z === n ? d : { ...d, t: d.t.slice(0, z), series: cut(d.series), ...(d.measured && { measured: cut(d.measured) }) };
}

// Minutes: straight from the grid operator, by way of our Worker. period is { from, to } in ms, or null for the last 48 hours.
function minutes(id, total, period) {
  const recent = !period || period.to > Date.now() - DAY;
  const key = `${total ? 'country' : 'zone'}=${id}${period ? `&from=${period.from}&to=${period.to}` : ''}`;
  let refreshing = false;
  return keep(key, recent ? 280e3 : Infinity, async () => {
    let d;
    const keyed = local && (period || id !== 'US-NY') && ['FI', 'US', 'BR', 'TW', 'LT', 'RO', 'BA', 'IT', 'RE', 'GP', 'GF', 'MQ', 'COR', 'HR', 'GE', 'AX', 'EC', 'PA', 'NI', 'TR', 'LK', 'MX', 'PR'].includes(id.split('-')[0]); // their keys or stored data are only on the live site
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
  const files = await Promise.all(zs.map((z) => keep(`day:${z}`, 6 * HOUR, () => get(`/data/history/${z}.json`, { cache: 'no-cache' }))));
  const d = joinDays(files, period ? utcDay(period.from) : undefined, period ? utcDay(period.to) : undefined);
  return { t: d.t.map(midnight), series: d.series, resolution: 'P1D', load: { t: d.load.t.map(midnight), mw: d.load.mw, resolution: 'P1D' } };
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

// Places with live figures of a short past or of load only, whose generation comes by month from another source (countries[id].monthly names it). Months, years and all years are
// those months; everything else, and a month or year that is not out yet, is the load, with d.lead for the colour on the map: the largest source of the newest month.
async function both(id, span, from) {
  const long = ['month', 'year', 'all'].includes(span.kind);
  if (long) try { return { ...(await slow(id, span, 'month')), from }; } catch (e) { if (span.kind === 'all') throw e; }
  const [d, m] = await Promise.all([long ? days(id, false, span) : minutes(id, false, span.kind === 'live' ? null : { from: span.from, to: span.to }), slow(id, { kind: 'live' }, 'month').catch(() => null)]);
  return Object.values(d.series).some((v) => v.length) ? d : { ...d, why: 'Monthly figures only', lead: m && dominant(await split(m, id), true) };
}

// span: { kind: 'live' | 'day' | 'week' | 'month' | 'year' | 'all', from, to }
export function power(id, total, span) {
  if (countries[id]?.monthly) return both(id, span, countries[id].monthly).then((d) => split(d, id));
  if (countries[id]?.step) return slow(id, span, countries[id].step).then((d) => split(d, id));
  if (span.kind === 'live') return minutes(id, total, null).then((d) => split(d, id));
  if (span.kind === 'day' || span.kind === 'week') return minutes(id, total, { from: span.from, to: span.to }).then((d) => split(d, id));
  return days(id, total, span.kind === 'all' ? null : span).then((d) => split(d, id));
}

let mixes = null;
const mix = () => (mixes ||= get('/data/fuels.json?v=9').catch((e) => { mixes = null; throw e; }));
// The API gives its answer with mixed figures shared out already; the files and the local preview come without.
// Readings belong to a month by UTC, as in the API; days and longer steps start at the visitor's own midnight.
export const monthOf = (d) => (d.resolution.startsWith('PT') ? (ms) => new Date(ms).toISOString() : (ms) => { const t = new Date(ms); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`; });
async function split(as, id) {
  const d = apart(sole(as, id), id);
  const known = !d.measured && mixed(d, id) && (await mix().catch(() => null));
  return known ? spread(d, id, known, monthOf(d)) : d;
}

// What each operator counts as "other", from the names it gives its own groups. Shown when the row is pointed at.
export const OTHER = { NZ: 'Live: factories that make heat and power together', SE: 'Live: solar and heat and power plants', TR: 'Waste heat', LV: 'Small plants, solar included', EC: 'Wind, solar, biomass and biogas', GT: 'Plants that burn both biomass and coal', AU: 'Energy from waste', CY: 'Small plants that also run at night, such as biogas', DE: 'Small conventional and small renewable groups', LU: 'Small conventional and small renewable groups', BE: 'Waste and other plants', CZ: "Alternative sources and factories' own plants", FI: 'Reserve plants and an estimate for small plants',
  PT: 'What REN calls other thermal', MK: 'Small plants on the local grids', HU: 'Waste, other renewables and other plants', PL: 'What PSE calls other and other renewable', IT: 'Power used on site by its producers' };
// The largest source, by the same rule as the list on the map page: every row for itself, the newest reading when live, otherwise the whole period.
export function dominant(d, live) {
  if (d.lead) return d.lead;
  const rows = Object.entries(d.series), split = rows.filter(([f]) => f !== 'total'), size = (v) => v.reduce((a, x) => a + Math.max(0, x || 0), 0);
  let i = live ? d.t.length - 1 : -1;
  while (i > 0 && !split.some(([, v]) => v[i] != null)) i--; // the newest hours may be a total only
  const sums = (split.some(([, v]) => size(v)) ? split : rows).map(([f, v]) => [f, i >= 0 ? Math.max(0, v[i] || 0) : size(v)]);
  const [fuel, v] = sums.reduce((a, b) => (b[1] > a[1] ? b : a), ['other', 0]);
  return v ? { fuel, color: colorOf(fuel) } : null;
}
