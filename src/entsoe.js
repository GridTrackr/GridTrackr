// ENTSO-E Transparency Platform: generation by type (16.1.B&C) and total load (6.1.A), as the grid operators report them.
// The key is the Worker secret ENTSO-E_API. It travels in the address, so an address must never end up in an error or a log.
import { HOUR, iso, fetchOk, build } from './common.js';

export const AREA = { NO1: '10YNO-1--------2', NO2: '10YNO-2--------T', NO3: '10YNO-3--------J', NO4: '10YNO-4--------9', NO5: '10Y1001A1001A48H',
  SE1: '10Y1001A1001A44P', SE2: '10Y1001A1001A45N', SE3: '10Y1001A1001A46L', SE4: '10Y1001A1001A47J' };
const TYPE = { B01: 'biomass', B02: 'lignite', B03: 'gas', B04: 'gas', B05: 'coal', B06: 'oil', B07: 'oil_shale', B08: 'other', B09: 'geothermal', B10: 'pumped_storage', B11: 'hydro', B12: 'hydro',
  B13: 'other', B14: 'nuclear', B15: 'other', B16: 'solar', B17: 'waste', B18: 'wind_offshore', B19: 'wind_onshore', B20: 'other', B25: 'storage' };
const STEP = { PT15M: HOUR / 4, PT30M: HOUR / 2, PT60M: HOUR, PT1H: HOUR };

// The answer's readings as [ms, type or 'load', MW, step in ms]. A value that stays the same is left out of the list, so each one holds until the next or the end of its period.
export function readings(xml) {
  const out = [], tag = (s, name) => s.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];
  for (const [, ts] of xml.matchAll(/<TimeSeries>([^]*?)<\/TimeSeries>/g)) {
    const type = tag(ts, 'psrType');
    if (type && !ts.includes('<inBiddingZone_Domain.mRID')) continue; // what plants use themselves, such as pumps, is not generation
    for (const [, p] of ts.matchAll(/<Period>([^]*?)<\/Period>/g)) {
      const start = Date.parse(tag(p, 'start')), end = Date.parse(tag(p, 'end')), step = STEP[tag(p, 'resolution')];
      if (!(end > start && step)) throw new Error('ENTSO-E sent a period that cannot be read');
      const points = [...p.matchAll(/<Point>([^]*?)<\/Point>/g)].map(([, x]) => [Number(tag(x, 'position')), Number(tag(x, 'quantity'))]).sort((a, b) => a[0] - b[0]);
      points.forEach(([n, mw], i) => {
        const until = points[i + 1]?.[0] ?? (end - start) / step + 1;
        for (let k = n; k < until; k++) out.push([start + (k - 1) * step, type || 'load', mw, step]);
      });
    }
  }
  return out;
}

async function ask(env, q, { since, until }) {
  const key = env?.['ENTSO-E_API'];
  if (!key) throw Object.assign(new Error('ENTSO-E key not set yet'), { status: 503 });
  const at = (ms) => iso(ms).replace(/\D/g, '').slice(0, 12);
  let xml;
  try {
    xml = await (await fetchOk(`https://web-api.tp.entsoe.eu/api?${new URLSearchParams({ securityToken: key, processType: 'A16', ...q, periodStart: at(Math.floor(since / HOUR) * HOUR), periodEnd: at(Math.ceil(until / HOUR) * HOUR) })}`)).text();
  } catch (e) { throw new Error(/answered \d+$/.test(e.message) ? e.message : 'ENTSO-E did not answer'); }
  if (xml.includes('<Acknowledgement_MarketDocument')) {
    if (/No matching data/i.test(xml)) return [];
    throw new Error('ENTSO-E refused the request');
  }
  return readings(xml);
}
export const generation = (span, env, area) => ask(env, { documentType: 'A75', in_Domain: area }, span);
export const load = (span, env, area) => ask(env, { documentType: 'A65', outBiddingZone_Domain: area }, span);
export const fuelOf = (type) => TYPE[type] || 'other';

/* ---------------- The newest hours, where the metered figures come a day or more later ---------------- */
// Collected into KV under "entsoe": { at, zones: { NO1: { from, step, series: { fuel: [MW] }, load: [MW] } } }, the last three days.
const BE = '10YBE----------2', KEEP = 72 * HOUR;
// Each type goes where the metered figures before it have it: Elhub counts everything burnt or unnamed as thermal; Sweden leaves its heat and power plants unnamed; Elia has waste in other.
const PLAIN = { B10: 'hydro', B11: 'hydro', B12: 'hydro', B14: 'nuclear', B16: 'solar', B18: 'wind_offshore', B19: 'wind_onshore' };
const FUEL = { N: (t) => PLAIN[t] || 'thermal', S: (t) => PLAIN[t] || 'other', B: (t) => (t === 'B17' ? 'other' : fuelOf(t)) };
const RESTS = ['B10', 'B25']; // left empty while they stand still

// whole: a stretch that is long over, where nothing is on its way any more.
export function tidy(gen, use, fuel, whole) {
  const types = {};
  for (const [ms, type, mw] of gen) (types[type] ||= new Map()).set(ms, mw);
  const all = Object.entries(types).map(([type, m]) => ({ type, m, last: Math.max(...m.keys()), idle: RESTS.includes(type) || [...m.values()].every((v) => !v) }));
  if (!all.some((x) => !x.idle)) throw new Error('ENTSO-E has no generation');
  // Up to where every type has come in; one that is hours behind the rest does not hold them up, but its fuel stays empty.
  const busy = all.filter((x) => !x.idle), top = Math.max(...busy.map((x) => x.last)), end = whole ? top : Math.min(...busy.map((x) => x.last).filter((ms) => ms > top - 3 * HOUR));
  const times = [...new Set(gen.map((r) => r[0]))].sort((a, b) => a - b), from = times[0], step = times.reduce((a, ms, i) => (i ? Math.min(a, ms - times[i - 1]) : a), HOUR);
  const line = (last, f) => Array.from({ length: Math.round((last - from) / step) + 1 }, (_, i) => f(from + i * step)), series = {};
  for (const { type, m, idle } of all) {
    const v = line(end, (ms) => m.get(ms) ?? (idle ? 0 : null)), f = fuel(type);
    series[f] = series[f] ? series[f].map((x, i) => (x === null || v[i] === null ? null : x + v[i])) : v;
  }
  const load = new Map(use.map(([ms, , mw]) => [ms, mw]));
  return { from, step, series, ...(load.size && { load: line(Math.max(...load.keys()), (ms) => load.get(ms) ?? null) }) };
}

// Puts newly read hours on to those kept before them, and drops what is older than three days.
export function join(old, z) {
  if (!old || old.step !== z.step || (z.from - old.from) % z.step || z.from < old.from || z.from > old.from + Object.values(old.series)[0].length * old.step) return z;
  const n = (z.from - old.from) / z.step, skip = Math.max(0, Math.min(n, Math.floor((Date.now() - KEEP - old.from) / z.step)));
  const line = (a, b) => [...Array.from({ length: n - skip }, (_, i) => a?.[skip + i] ?? null), ...b], series = {};
  for (const f of new Set([...Object.keys(old.series), ...Object.keys(z.series)])) series[f] = line(old.series[f], z.series[f] || Object.values(z.series)[0].map(() => (['pumped_storage', 'storage'].includes(f) ? 0 : null))); // those are left empty while they stand still
  return { from: old.from + skip * z.step, step: z.step, series, ...((old.load || z.load) && { load: line(old.load, z.load || []) }) };
}

export async function collectEntsoe(env) {
  if (!env?.['ENTSO-E_API']) return;
  // ENTSO-E is slow at times: the last hours every five minutes, all three days once an hour, for what has been corrected since.
  const now = Date.now(), all = new Date(now).getUTCMinutes() < 5, old = (await env.GT.get('entsoe', 'json'))?.zones || {}, zones = {};
  const read = async ([zone, area], last) => {
    const span = { since: now - (all || !old[zone] ? KEEP : 8 * HOUR), until: now };
    try {
      // Sweden's load by zone jumps by thousands of MW here, so it stays with eSett; Belgium's is newer at Elia.
      const [gen, use] = await Promise.all([generation(span, env, area), zone[0] === 'N' ? load(span, env, area) : []]);
      zones[zone] = join(old[zone], tidy(gen, use, FUEL[zone[0]]));
    } catch (e) {
      if (!last) return true;
      console.error('collectEntsoe', zone, e.message);
      if (old[zone]) zones[zone] = old[zone];
    }
  };
  const again = []; // one zone at a time, gently, and once more at the end for those it did not answer
  for (const x of Object.entries({ ...AREA, BE })) if (await read(x)) again.push(x);
  for (const x of again) await read(x, true);
  await env.GT.put('entsoe', JSON.stringify({ at: iso(now), zones }));
}

// A zone's metered figures, followed by ENTSO-E's for the hours after them. The metered ones always win, so these give way as soon as those are out.
const RES = { ...STEP, PT5M: HOUR / 12 };
export async function withNewest(out, zone, { since, until }, env) {
  if (until < Date.now() - KEEP || !env?.GT) return out;
  const z = (await env.GT.get('entsoe', 'json').catch(() => null))?.zones?.[zone];
  if (!z) return out;
  // [ms, MW] on the metered figures' own time step, from the first step after them; a step counts once all of it is there.
  const after = (t, v, step) => {
    const got = [], start = t.length ? Date.parse(t.at(-1)) + step : Math.ceil(Math.max(since, z.from) / step) * step;
    for (let ms = Math.max(start, Math.ceil(z.from / step) * step); ms + step <= Math.min(until, z.from + v.length * z.step); ms += step) {
      const i = Math.floor((ms - z.from) / z.step), x = v.slice(i, i + Math.max(1, Math.round(step / z.step)));
      if (x.every((y) => y !== null)) got.push([ms, x.reduce((a, y) => a + y, 0) / x.length]);
    }
    return got;
  };
  const fresh = Object.entries(z.series).filter(([f, v]) => out.series[f] || v.some((x) => x)).flatMap(([f, v]) => after(out.t, v, RES[out.resolution]).map(([ms, x]) => [ms, f, x]));
  if (!fresh.length) return out;
  const from = until > Date.now() ? Math.min(since - 1, Math.max(...fresh.map((r) => r[0])) - 48 * HOUR) : -Infinity, keep = (r) => r[0] > from, { load: l } = out;
  const lrows = l ? [...l.t.map((x, i) => [Date.parse(x), l.mw[i]]), ...(z.load ? after(l.t, z.load, RES[l.resolution]) : [])] : [];
  return build([...Object.entries(out.series).flatMap(([f, v]) => v.map((x, i) => [Date.parse(out.t[i]), f, x])), ...fresh].filter(keep), {
    whole: true, resolution: out.resolution,
    source: { name: `${out.source.name} + ENTSO-E`, url: out.source.url, licence: `${out.source.licence} + ENTSO-E's terms`, credit: `${out.source.credit}, ENTSO-E` },
    note: `${out.note} The hours after that are what the grid operator has sent to ENTSO-E, until the metered figures are out.`,
    load: l && { rows: lrows.filter(keep), resolution: l.resolution, note: l.note },
  });
}

/* ---------------- Italy's market zones: generation by type and load, which Terna's own service does not split or has a day later ---------------- */
// Kept in KV by zone and UTC month, "itz:NORD:2026-12": { step, v: { type or 'load': [MW per quarter of an hour from the month's start] } }; step is the finest the zone sent that month.
// "itz" says when each zone is to be read again (at), how many months back it has been read (back) and up to when its load is whole (whole).
export const ITALY = { NORD: '10Y1001A1001A73I', CNOR: '10Y1001A1001A70O', CSUD: '10Y1001A1001A71M', SUD: '10Y1001A1001A788', CALA: '10Y1001C--00096J', SICI: '10Y1001A1001A75E', SARD: '10Y1001A1001A74G' };
const SLOT = HOUR / 4, ITALY_FROM = Date.UTC(2021, 0, 1); // the zones were others before 2021
// The newest quarters of the load come in far too low (3,177 MW in the north, a quarter of an hour after 17,038), some zones sooner whole than others, and are put right later. So the load is
// taken up to the first jump of the last hours that demand does not make, less one quarter, as the one before the jump was still 2% low. In six months of 2026 the zones together moved by 11% at most
// from one quarter to the next (once by 18%), the four steady ones by 23%; the south, Calabria and Sardinia can by more.
const JUMP = { NORD: 0.25, CNOR: 0.25, CSUD: 0.25, SICI: 0.25, SUD: 0.6, CALA: 0.6, SARD: 0.6 };
export function wholeUntil(uses) { // { NORD: [[ms, 'load', MW]] }
  const maps = Object.entries(uses).map(([zone, use]) => [JUMP[zone], new Map(use.map(([ms, , mw]) => [ms, mw]))]), end = Math.max(...maps.flatMap(([, m]) => [...m.keys()]));
  const sum = (ms) => maps.reduce((a, [, m]) => a + (m.get(ms) ?? NaN), 0), far = (a, b, most) => !(Math.abs(b - a) <= a * most);
  for (let ms = end - 6 * HOUR; ms <= end; ms += SLOT) if (far(sum(ms - SLOT), sum(ms), 0.125) || maps.some(([most, m]) => far(m.get(ms - SLOT), m.get(ms), most))) return ms - SLOT;
  return end;
}
async function saveItaly(env, zone, rows, span) {
  const months = {};
  for (const [ms, type, mw, step] of rows) if (Number.isFinite(mw)) for (let t = ms; t < ms + step; t += SLOT) if (t >= span.since && t < span.until) {
    const m = (months[monthOf(t)] ||= { step, v: {} });
    m.step = Math.min(m.step, step); (m.v[type] ||= []).push([t, mw]);
  }
  for (const [name, { step, v }] of Object.entries(months)) {
    const key = `itz:${zone}:${name}`, start = Date.parse(`${name}-01T00:00Z`), old = await env.GT.get(key, 'json'), all = {};
    for (const type of new Set([...Object.keys(old?.v || {}), ...Object.keys(v)])) { const a = [...(old?.v[type] || [])]; for (const [t, mw] of v[type] || []) a[(t - start) / SLOT] = mw; all[type] = Array.from(a, (x) => x ?? null); }
    const text = JSON.stringify({ step: Math.min(step, old?.step || HOUR), v: all });
    if (text !== JSON.stringify(old)) await env.GT.put(key, text);
  }
}
// Each zone's last three days every quarter of an hour, ten days once a night for what has been corrected; then older months, the newest first, for as long as a run has time.
export async function collectItaly(env) {
  if (!env?.['ENTSO-E_API']) return;
  const now = Date.now(), names = Object.keys(ITALY), state = (await env.GT.get('itz', 'json')) || {}, at = (state.at ||= {}), back = (state.back ||= {}), failed = new Set(), uses = {};
  const read = async (zone, span) => {
    try {
      const [gen, use] = await Promise.all([generation(span, env, ITALY[zone]), load(span, env, ITALY[zone])]);
      await saveItaly(env, zone, [...gen, ...use], span);
      if (use.length && span.since > now - 11 * DAY && span.until === now) uses[zone] = use;
      return true;
    } catch (e) { failed.add(zone); console.error('collectItaly', zone, monthOf(span.since), e.message); return false; }
  };
  const days = new Date(now).getUTCHours() === 2 ? 10 : 3;
  for (const zone of names.filter((z) => (at[z] || 0) <= now)) at[zone] = now + ((await read(zone, { since: Math.floor(now / HOUR) * HOUR - days * DAY, until: now })) ? 14 : 4) * 60e3;
  if (Object.keys(uses).length >= 5) state.whole = wholeUntil(uses);
  while (Date.now() < now + 90e3) {
    const zone = names.filter((z) => !failed.has(z) && monthStart(now, -(back[z] || 0)) >= ITALY_FROM).sort((a, b) => (back[a] || 0) - (back[b] || 0))[0], k = back[zone] || 0;
    if (!zone) break;
    if (await read(zone, { since: monthStart(now, -k), until: Math.min(now, monthStart(now, 1 - k)) })) back[zone] = k + 1;
  }
  await env.GT.put('itz', JSON.stringify(state));
}
// Types that cannot be there: from 31 October 2024 to 3 February 2025 some zones were sent others' plants as well, such as 1,000 MW of natural gas in Sardinia, which has none, and 3,000 MW of oil in the centre-north.
const STRAY = { CNOR: ['B05', 'B06'], CALA: ['B05', 'B06'], SICI: ['B05', 'B17'], SARD: ['B04', 'B17'] };
// A type that stands still is often left out, solar at night too. That is zero where the type is never more than a hundredth of the zone's peak, or for less than a day
// between values near zero; any other gap stays one. rows: [ms, type, MW] on one time step.
export function fillZeros(rows, step) {
  const times = [...new Set(rows.map((r) => r[0]))].sort((a, b) => a - b), types = {}, sum = new Map(), out = [];
  for (const [ms, type, mw] of rows) { (types[type] ||= new Map()).set(ms, mw); sum.set(ms, (sum.get(ms) || 0) + mw); }
  const peak = Math.max(...sum.values());
  for (const [type, m] of Object.entries(types)) {
    const top = Math.max(...m.values()), low = (ms) => ms === undefined || m.get(ms) <= top / (type === 'B16' ? 4 : 20); // solar can be well above zero an hour before it is left out
    for (let i = 0; i < times.length; i++) {
      if (m.has(times[i])) continue;
      let k = i; while (k < times.length && !m.has(times[k])) k++;
      if (top <= peak / 100 || ((k - i) * step < 20 * HOUR && low(times[i - 1]) && low(times[k]))) for (let j = i; j < k; j++) out.push([times[j], type, 0]);
      i = k;
    }
  }
  return [...rows, ...out];
}
export async function italianZone({ since, until }, env, zone) {
  if (!env?.GT) throw Object.assign(new Error('European data store not set up yet'), { status: 503 });
  const names = []; for (let ms = since; ms < until; ms = monthStart(ms, 1)) names.push(monthOf(ms));
  const gen = [], use = [], whole = until < Date.now() - 3 * DAY ? Infinity : (await env.GT.get('itz', 'json'))?.whole ?? Date.now() - 3 * HOUR;
  let step = SLOT;
  (await Promise.all(names.map((m) => env.GT.get(`itz:${zone}:${m}`, 'json')))).forEach((month, k) => {
    const start = Date.parse(`${names[k]}-01T00:00Z`), every = (month?.step || SLOT) / SLOT;
    let any = false;
    const { B15: twin, ...types } = month?.v || {};
    if (twin) types.B25 = Array.from({ length: Math.max(twin.length, types.B25?.length || 0) }, (_, i) => types.B25?.[i] ?? twin[i] ?? null); // until July 2025 the batteries came twice, as "other renewable" too
    for (const [type, v] of Object.entries(types)) for (let i = 0; i < v.length && !STRAY[zone]?.includes(type) && !(type === 'B09' && zone !== 'CNOR'); i += every) { // geothermal is only in the centre-north, and sent as zero elsewhere for some months
      const ms = start + i * SLOT;
      if (v[i] !== null && ms >= since && ms < until && !(type === 'load' && ms >= whole)) { any = true; (type === 'load' ? use : gen).push([ms, type, v[i]]); }
    }
    if (any) step = Math.max(step, month.step);
  });
  const z = gen.length ? tidy(fillZeros(gen, step), use, fuelOf, until < Date.now() - 3 * DAY) : { series: {} }, rows = Object.entries(z.series).flatMap(([f, v]) => v.map((x, i) => [z.from + i * z.step, f, x]));
  const out = build(rows, { whole: true, resolution: NAME[step], source: { name: 'ENTSO-E', url: 'https://transparency.entsoe.eu/', licence: "ENTSO-E's terms", credit: 'Terna, ENTSO-E' },
    note: 'Net generation, as Terna sends it to ENTSO-E. The power that producers use on site is not included.', load: { rows: use.map(([ms, , mw]) => [ms, mw]), resolution: NAME[step], note: 'Total load, without the power that producers use on site.' } });
  return rows.length ? out : { ...out, t: out.load.t };
}

/* ---------------- The day-ahead forecast of the load (6.1.B), which is on ENTSO-E's free re-use list ---------------- */
// Kept in KV by zone and UTC month, "fc:EE:2026-12": { step, mw: { ms: MW } }; "fc" says how many months back each zone goes and, under "at", when it is to be read again. Moldova and Turkey are not on the list, and Great Britain sends nothing.
export const FORECAST = { ...AREA, BE, BA: '10YBA-JPCC-----D', BG: '10YCA-BULGARIA-R', CY: '10YCY-1001A0003J', CZ: '10YCZ-CEPS-----N', DE: '10Y1001A1001A83F', DK1: '10YDK-1--------W', DK2: '10YDK-2--------M', EE: '10Y1001A1001A39I',
  FI: '10YFI-1--------U', FR: '10YFR-RTE------C', 'GB-NIR': '10Y1001A1001A016', GE: '10Y1001A1001B012', GR: '10YGR-HTSO-----Y', HR: '10YHR-HEP------M', HU: '10YHU-MAVIR----U', IE: '10YIE-1001A00010', IT: '10YIT-GRTN-----B', LT: '10YLT-1001A0008Q',
  LU: '10YLU-CEGEDEL-NQ', LV: '10YLV-1001A00074', PL: '10YPL-AREA-----S', RO: '10YRO-TEL------P', SI: '10YSI-ELES-----O' };
const BACK = 12; // months of forecasts kept before this one
const monthOf = (ms) => iso(ms).slice(0, 7), monthStart = (now, k) => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1); };
const DAY = 24 * HOUR;
async function saveForecast(env, zone, rows, span) {
  const months = {};
  for (const [ms, , mw] of rows) if (ms >= span.since && ms < span.until && Number.isFinite(mw)) (months[monthOf(ms)] ||= {})[ms] = mw;
  for (const [m, mw] of Object.entries(months)) {
    const key = `fc:${zone}:${m}`, old = await env.GT.get(key, 'json'), all = { ...old?.mw, ...mw }, times = Object.keys(all).map(Number).sort((a, b) => a - b);
    const text = JSON.stringify({ step: times.reduce((a, ms, i) => (i ? Math.min(a, ms - times[i - 1]) : a), HOUR), mw: all });
    if (text !== JSON.stringify(old)) await env.GT.put(key, text);
  }
}
// Each zone about once an hour, and one older month at a time until there is a year.
export async function collectForecast(env) {
  if (!env?.['ENTSO-E_API']) return;
  const now = Date.now(), names = Object.keys(FORECAST), state = (await env.GT.get('fc', 'json')) || {}, at = (state.at ||= {});
  const read = async (zone, span) => { const rows = await ask(env, { documentType: 'A65', processType: 'A01', outBiddingZone_Domain: FORECAST[zone] }, span); await saveForecast(env, zone, rows, span); };
  for (const zone of names.filter((z) => (at[z] || 0) <= now).sort((a, b) => (at[a] || 0) - (at[b] || 0)).slice(0, 4)) {
    try { await read(zone, { since: Math.floor(now / DAY) * DAY - DAY, until: Math.floor(now / DAY) * DAY + 3 * DAY }); at[zone] = now + 55 * 60e3; } catch (e) { at[zone] = now + 9 * 60e3; console.error('collectForecast', zone, e.message); }
  }
  // state: how many months back a zone has been read, this month being the first.
  const left = names.filter((z) => (state[z] || 0) <= BACK), zone = left[Math.floor(now / (HOUR / 12)) % left.length]; // in turn, so that one that fails does not hold up the rest
  const k = state[zone] || 0;
  if (zone) try { await read(zone, { since: monthStart(now, -k), until: monthStart(now, 1 - k) }); state[zone] = k + 1; } catch (e) { console.error('collectForecast', zone, monthOf(monthStart(now, -k)), e.message); }
  await env.GT.put('fc', JSON.stringify(state));
}
// The forecast for a zone, or for several added up at the moments all of them have. Null where one has none.
const NAME = { [HOUR / 4]: 'PT15M', [HOUR / 2]: 'PT30M', [HOUR]: 'PT1H' };
// Only where the forecast was within 5% of our own load on average, both in December 2026 and from August on: elsewhere the two count different things.
// Not so: CZ, DK1, EE, HU, IT, LV, SE2, SI. Not compared, for want of our own daily load: BG, HR, LT, GB-NIR. Sweden as a whole fits, though SE2 on its own does not.
const FITS = ['BA', 'BE', 'CY', 'DE', 'DK2', 'FI', 'FR', 'GE', 'GR', 'IE', 'LU', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5', 'PL', 'RO', 'SE1', 'SE3', 'SE4'], WHOLE = ['SE1,SE2,SE3,SE4'];
export async function loadForecast(zones, { since, until }, env) {
  if (!env?.GT || !zones.length || (zones.some((z) => !FITS.includes(z)) && !WHOLE.includes([...zones].sort().join()))) return null;
  const months = [...new Set([since, until - 1].map(monthOf))];
  const parts = await Promise.all(zones.map(async (z) => (await Promise.all(months.map((m) => env.GT.get(`fc:${z}:${m}`, 'json').catch(() => null)))).filter(Boolean)));
  if (parts.some((p) => !p.length)) return null;
  const step = Math.max(...parts.flat().map((p) => p.step)), sums = new Map();
  for (const p of parts) {
    const mine = new Map();
    for (const { mw } of p) for (const [k, v] of Object.entries(mw)) { const ms = Math.floor(k / step) * step, o = mine.get(ms) || mine.set(ms, [0, 0]).get(ms); if (ms >= since && ms < until) { o[0] += v; o[1]++; } }
    for (const [ms, [v, n]] of mine) if (n) { const o = sums.get(ms) || sums.set(ms, [0, 0]).get(ms); o[0] += v / n; o[1]++; }
  }
  const t = [...sums].filter(([, o]) => o[1] === zones.length).map(([ms]) => ms).sort((a, b) => a - b);
  return t.length ? { resolution: NAME[step], note: "The grid operator's forecast of the total load, made the day before.", source: { name: 'ENTSO-E', url: 'https://transparency.entsoe.eu/', licence: 'CC BY 4.0', credit: 'ENTSO-E Transparency Platform' },
    t: t.map(iso), mw: t.map((ms) => Math.round(sums.get(ms)[0] * 10) / 10) } : null;
}

/* ---------------- How new ENTSO-E is for the rest of Europe, kept in KV under check:entsoe; nothing on the site or in the API uses it ---------------- */
const LOOK = { DE: '10Y1001A1001A83F', 'DE-TenneT': '10YDE-EON------1', AT: '10YAT-APG------L', BA: '10YBA-JPCC-----D', BG: '10YCA-BULGARIA-R', CH: '10YCH-SWISSGRIDZ', CZ: '10YCZ-CEPS-----N', DK1: '10YDK-1--------W', DK2: '10YDK-2--------M', EE: '10Y1001A1001A39I',
  ES: '10YES-REE------0', FI: '10YFI-1--------U', FR: '10YFR-RTE------C', GR: '10YGR-HTSO-----Y', HR: '10YHR-HEP------M', HU: '10YHU-MAVIR----U', IE: '10Y1001A1001A59C', IT: '10YIT-GRTN-----B', LT: '10YLT-1001A0008Q', LU: '10YLU-CEGEDEL-NQ', LV: '10YLV-1001A00074',
  AL: '10YAL-KESH-----5', ME: '10YCS-CG-TSO---S', MK: '10YMK-MEPSO----8', NL: '10YNL----------L', PL: '10YPL-AREA-----S', PT: '10YPT-REN------W', RO: '10YRO-TEL------P', RS: '10YCS-SERBIATSOV', SI: '10YSI-ELES-----O', SK: '10YSK-SEPS-----K', UA: '10Y1001C--00003F' };
export async function checkEntsoe(env) {
  if (!env?.['ENTSO-E_API'] || Math.floor(new Date().getUTCMinutes() / 5) !== 3) return; // once an hour: it takes ten minutes
  const now = Date.now(), span = { since: now - 24 * HOUR, until: now }, old = (await env.GT.get('check:entsoe', 'json')) || {}, newest = {}, hours = {};
  for (const [name, area] of Object.entries(LOOK)) {
    const got = await Promise.all([generation, load].map((f) => f(span, env, area).catch((e) => e.message)));
    newest[name] = got.map((r) => (typeof r === 'string' ? r : r.length ? iso(r.reduce((m, x) => Math.max(m, x[0]), 0)) : null));
    // The latest hourly means by type, to set beside the operators' own figures.
    hours[name] = got.map((r) => { const o = {}; if (typeof r !== 'string') for (const [ms, type, mw] of r) { const h = iso(Math.floor(ms / HOUR) * HOUR).slice(8, 13), s = ((o[type] ||= {})[h] ||= [0, 0]); s[0] += mw; s[1]++; } return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([h, [a, n]]) => [h, Math.round(a / n)]))])); });
  }
  await env.GT.put('check:entsoe', JSON.stringify({ at: iso(now), hours, seen: [...(old.seen || []).slice(-150), { at: iso(now), newest }] }), { expirationTtl: 7 * 86400 });
}
