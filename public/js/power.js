// Generation and load for a zone or country, over any period. Shared by the map page and the front page map.
import { get, countries, zonesOf } from '/js/coverage.js';

export const FUELS = {
  nuclear: 'Nuclear', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil', thermal: 'Thermal', biomass: 'Biomass', hydro: 'Hydro',
  pumped_storage: 'Pumped storage', wind_onshore: 'Wind onshore', wind_offshore: 'Wind offshore', wind: 'Wind', solar: 'Solar', geothermal: 'Geothermal',
  storage: 'Batteries', renewable: 'Renewables', other: 'Other', rest: 'All other sources', total: 'All sources together',
};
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

// Minutes: straight from the grid operator, by way of our Worker. period is { from, to } in ms, or null for the last 48 hours.
function minutes(id, total, period) {
  const recent = !period || period.to > Date.now() - DAY;
  const key = `${total ? 'country' : 'zone'}=${id}${period ? `&from=${period.from}&to=${period.to}` : ''}`;
  let refreshing = false;
  return keep(key, recent ? 280e3 : Infinity, async () => {
    let d;
    const keyed = local && ['FI', 'US', 'BR', 'TW', 'LT', 'RO', 'MD', 'BA'].includes(id.split('-')[0]); // their keys or stored data are only on the live site
    if (local && !keyed) {
      globalThis.GT_DEV_PROXY = true;
      const m = await import('/__src/sources.js'); // local preview only: the same code the Worker runs
      d = await (total ? m.getCountry : m.getPower)(id, {}, period || undefined);
    } else {
      const q = new URLSearchParams({ [total ? 'country' : 'zone']: id, ...(period && { from: new Date(period.from).toISOString(), to: new Date(period.to).toISOString() }) });
      const r = await fetch(`${keyed ? 'https://gridtrackr.com' : ''}/api/power?${q}`, { cache: 'no-cache' });
      d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      refreshing = r.headers.has('x-refreshing');
      if (refreshing) setTimeout(() => cache.delete(key), 8e3); // newer readings are on their way
    }
    return { ...d, refreshing, t: d.t.map(Date.parse), load: d.load && { ...d.load, t: d.load.t.map(Date.parse) } };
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
  const has = (f, d) => Object.values(f.series).some((v) => v[d - f.first] != null);
  const ok = list.filter((d) => files.every((f) => has(f, d)));
  const sum = (d, pick) => { let s = null; for (const f of files) { const v = pick(f)?.[d - f.first]; if (v != null) s = (s ?? 0) + v; } return s; };
  const names = Object.keys(FUELS).filter((k) => files.some((f) => f.series[k]));
  const series = Object.fromEntries(names.map((k) => [k, ok.map((d) => sum(d, (f) => f.series[k]))]).filter(([, v]) => v.some((x) => x != null)));
  const l = ok.filter((d) => files.every((f) => f.load[d - f.first] != null));
  return { t: ok.map(midnight), series, resolution: 'P1D', load: { t: l.map(midnight), mw: l.map((d) => sum(d, (f) => f.load)), resolution: 'P1D' } };
}

// span: { kind: 'live' | 'day' | 'week' | 'month' | 'year' | 'all', from, to }
export function power(id, total, span) {
  if (span.kind === 'live') return minutes(id, total, null);
  if (span.kind === 'day' || span.kind === 'week') return minutes(id, total, { from: span.from, to: span.to });
  return days(id, total, span.kind === 'all' ? null : span);
}

// The largest source over the period. Onshore and offshore wind count as one, and so do hard coal and lignite.
const GROUP = { wind_onshore: 'wind', wind_offshore: 'wind', lignite: 'coal' };
// What is inside a figure that the operator does not split by fuel: shares from Eurostat's monthly figures (scripts/fuels.py),
// for the months of the period on the page, or the latest twelve when it is too recent. Czech gas has its own row already.
const BURNT = ['coal', 'gas', 'oil', 'biomass', 'waste'], REST = [...BURNT, 'hydro'];
const PARTS = {
  CZ: { thermal: ['coal', 'oil', 'biomass', 'waste'] }, EE: { renewable: ['wind', 'biomass', 'solar', 'hydro'] }, PL: { rest: REST }, IE: { rest: REST },
  ...Object.fromEntries(['BG', 'DK', 'FI', 'LT', 'SE', 'SI'].map((c) => [c, { thermal: BURNT }])),
};
// Where Eurostat has no figure, or not a separate one.
const WORDS = { NO: { thermal: 'Mostly gas and waste' }, EE: { rest: 'Mostly oil shale' }, GB: { rest: 'Mostly gas' }, BR: { thermal: 'Gas, biomass, nuclear, coal and oil' }, TW: { thermal: 'Combined heat and power' } };
// What each operator counts as "other", from the names it gives its own groups.
const OTHER = { DE: 'Small conventional and small renewable groups', LU: 'Small conventional and small renewable groups', BE: 'Waste and other plants', CZ: "Alternative sources and factories' own plants", FI: 'Reserve plants and an estimate for small plants',
  HU: 'Waste, other renewables and other plants', GB: 'Not explained by Elexon', LT: 'Not explained by Litgrid', US: 'Not explained by EIA' };
let monthly = null;
export async function inside(country, fuel, span) {
  const parts = PARTS[country]?.[fuel];
  if (!parts) return (fuel === 'other' ? OTHER[country] : WORDS[country]?.[fuel]) || '';
  const all = (await (monthly ||= get('/data/fuels.json?v=1').catch((e) => { monthly = null; throw e; }))).countries[country], out = Object.keys(all).sort();
  const key = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  let months = span.kind === 'all' ? out : span.kind === 'live' ? [] : out.filter((m) => m >= key(span.from) && m <= key(span.to - 1));
  const recent = !months.length;
  if (recent) { if (span.from && key(span.from) < out[0]) return ''; months = out.slice(-12); }
  const name = (m) => new Date(`${m}-15`).toLocaleString('en-GB', { month: 'short', year: 'numeric' });
  const sums = parts.map((p) => [p, months.reduce((t, m) => t + (all[m][p] || 0), 0)]).sort((x, y) => y[1] - x[1]), total = sums.reduce((t, x) => t + x[1], 0);
  const list = sums.map(([p, v]) => [p, Math.round((v / total) * 100)]).filter((x) => x[1] > 0).map(([p, v]) => `${p} ${v}%`).join(', ');
  const when = recent ? `12 months to ${name(months.at(-1))}` : months.length === 1 ? name(months[0]) : months.length === 12 && span.kind === 'year' ? months[0].slice(0, 4) : `${name(months[0])} to ${name(months.at(-1))}`;
  return `${list[0].toUpperCase()}${list.slice(1)} (Eurostat, ${when})`;
}
export function dominant(d) {
  const sums = {}, parts = {};
  let all = 0;
  for (const [f, v] of Object.entries(d.series)) {
    const s = v.reduce((a, x) => a + Math.max(0, x || 0), 0), k = GROUP[f] || f;
    sums[k] = (sums[k] || 0) + s; parts[f] = s; all += s;
  }
  if (Object.keys(sums).some((k) => k !== 'total' && sums[k])) delete sums.total; // hours not split by source say nothing about the largest one
  const [k, v] = Object.entries(sums).reduce((a, b) => (b[1] > a[1] ? b : a), ['other', 0]);
  if (!v) return null;
  const fuel = k === 'coal' && (parts.lignite || 0) > (parts.coal || 0) ? 'lignite' : k;
  return { fuel, name: { coal: 'Coal', thermal: 'Thermal', rest: 'Other', total: 'Not split' }[k] || FUELS[k], share: Math.round((v / all) * 100), color: colorOf(fuel) };
}
