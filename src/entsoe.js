// ENTSO-E Transparency Platform: generation by type (16.1.B&C) and total load (6.1.A), as the grid operators report them.
// The key is the Worker secret ENTSO-E_API. It travels in the address, so an address must never end up in an error or a log.
import { HOUR, iso, fetchOk, build } from './common.js';

export const AREA = { NO1: '10YNO-1--------2', NO2: '10YNO-2--------T', NO3: '10YNO-3--------J', NO4: '10YNO-4--------9', NO5: '10Y1001A1001A48H',
  SE1: '10Y1001A1001A44P', SE2: '10Y1001A1001A45N', SE3: '10Y1001A1001A46L', SE4: '10Y1001A1001A47J' };
const TYPE = { B01: 'biomass', B02: 'lignite', B03: 'gas', B04: 'gas', B05: 'coal', B06: 'oil', B07: 'oil_shale', B08: 'other', B09: 'geothermal', B10: 'pumped_storage', B11: 'hydro', B12: 'hydro',
  B13: 'other', B14: 'nuclear', B15: 'other', B16: 'solar', B17: 'waste', B18: 'wind_offshore', B19: 'wind_onshore', B20: 'other', B25: 'storage' };
const STEP = { PT15M: HOUR / 4, PT30M: HOUR / 2, PT60M: HOUR, PT1H: HOUR };

// The answer's readings as [ms, type or 'load', MW]. A value that stays the same is left out of the list, so each one holds until the next or the end of its period.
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
        for (let k = n; k < until; k++) out.push([start + (k - 1) * step, type || 'load', mw]);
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
const BE = '10YBE----------2', IT = '10YIT-GRTN-----B', KEEP = 72 * HOUR;
// Each type goes where the metered figures before it have it: Elhub counts everything burnt or unnamed as thermal; Sweden leaves its heat and power plants unnamed; Elia has waste in other; Terna has one figure for wind and one for everything burnt.
const PLAIN = { B10: 'hydro', B11: 'hydro', B12: 'hydro', B14: 'nuclear', B16: 'solar', B18: 'wind_offshore', B19: 'wind_onshore' };
const FUEL = { N: (t) => PLAIN[t] || 'thermal', S: (t) => PLAIN[t] || 'other', B: (t) => (t === 'B17' ? 'other' : fuelOf(t)),
  I: (t) => (PLAIN[t] || ({ B09: 'geothermal', B25: 'storage' }[t] || 'thermal')).replace(/_o..?shore$/, '') };
const RESTS = ['B10', 'B25']; // left empty while they stand still

export function tidy(gen, use, fuel) {
  const types = {};
  for (const [ms, type, mw] of gen) (types[type] ||= new Map()).set(ms, mw);
  const all = Object.entries(types).map(([type, m]) => ({ type, m, last: Math.max(...m.keys()), idle: RESTS.includes(type) || [...m.values()].every((v) => !v) }));
  if (!all.some((x) => !x.idle)) throw new Error('ENTSO-E has no generation');
  // Up to where every type has come in; one that is hours behind the rest does not hold them up, but its fuel stays empty.
  const busy = all.filter((x) => !x.idle), top = Math.max(...busy.map((x) => x.last)), end = Math.min(...busy.map((x) => x.last).filter((ms) => ms > top - 3 * HOUR));
  const times = [...new Set(gen.map((r) => r[0]))].sort((a, b) => a - b), from = times[0], step = times.reduce((a, ms, i) => (i ? Math.min(a, ms - times[i - 1]) : a), HOUR);
  const line = (last, f) => Array.from({ length: Math.round((last - from) / step) + 1 }, (_, i) => f(from + i * step)), series = {};
  for (const { type, m, idle } of all) {
    const v = line(end, (ms) => m.get(ms) ?? (idle ? 0 : null)), f = fuel(type);
    series[f] = series[f] ? series[f].map((x, i) => (x === null || v[i] === null ? null : x + v[i])) : v;
  }
  const load = new Map(use.map(([ms, , mw]) => [ms, mw]));
  return { from, step, series, ...(load.size && { load: line(Math.max(...load.keys()), (ms) => load.get(ms) ?? null) }) };
}

// Italy's newest quarters can come in before all of the country is in them. Load never falls by a tenth in a quarter of an hour, so both lines end where it seems to.
export function whole(z) {
  if (!z.load) return z;
  const late = Math.max(1, z.load.length - Math.round((4 * HOUR) / z.step)), drop = z.load.findIndex((v, i) => i >= late && (v === null || v < 0.9 * z.load[i - 1])), n = drop < 0 ? z.load.length : drop;
  return { ...z, series: Object.fromEntries(Object.entries(z.series).map(([f, v]) => [f, v.slice(0, n)])), load: z.load.slice(0, n) };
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
      const [gen, use] = await Promise.all([generation(span, env, area), 'NI'.includes(zone[0]) ? load(span, env, area) : []]);
      const z = tidy(gen, use, FUEL[zone[0]]);
      zones[zone] = join(old[zone], zone === 'IT' ? whole(z) : z);
    } catch (e) {
      if (!last) return true;
      console.error('collectEntsoe', zone, e.message);
      if (old[zone]) zones[zone] = old[zone];
    }
  };
  const again = []; // one zone at a time, gently, and once more at the end for those it did not answer
  for (const x of Object.entries({ ...AREA, BE, IT })) if (await read(x)) again.push(x);
  for (const x of again) await read(x, true);
  await env.GT.put('entsoe', JSON.stringify({ at: iso(now), zones }));
}

// A zone's metered figures, followed by ENTSO-E's for the hours after them. The metered ones always win, so these give way as soon as those are out.
const RES = { ...STEP, PT5M: HOUR / 12 };
export async function withNewest(out, zone, { since, until }, env) {
  if (until < Date.now() - KEEP || !env?.GT) return out;
  const z = (await env.GT.get('entsoe', 'json').catch(() => null))?.zones?.[zone];
  if (!z) return out;
  // What Italian producers use on site is not in ENTSO-E's figures, neither in generation nor in load. The live view leaves it out of Terna's too, so that both parts measure the same.
  const cut = zone === 'IT' && until - since < 72 * HOUR && out.series.other && out.load, site = cut && new Map(out.t.map((x, i) => [x, out.series.other[i]]));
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
  if (cut) out = { ...out, series: Object.fromEntries(Object.entries(out.series).filter(([f]) => f !== 'other')), load: { ...out.load, mw: out.load.mw.map((v, i) => (v === null || site.get(out.load.t[i]) == null ? null : v - site.get(out.load.t[i]))) }, note: 'Net generation and load, without what producers use on site.' };
  const from = until > Date.now() ? Math.min(since - 1, Math.max(...fresh.map((r) => r[0])) - 48 * HOUR) : -Infinity, keep = (r) => r[0] > from, { load: l } = out;
  const lrows = l ? [...l.t.map((x, i) => [Date.parse(x), l.mw[i]]), ...(z.load ? after(l.t, z.load, RES[l.resolution]) : [])] : [];
  return build([...Object.entries(out.series).flatMap(([f, v]) => v.map((x, i) => [Date.parse(out.t[i]), f, x])), ...fresh].filter(keep), {
    whole: true, resolution: out.resolution,
    source: { name: `${out.source.name} + ENTSO-E`, url: out.source.url, licence: `${out.source.licence} + ENTSO-E's terms`, credit: `${out.source.credit}, ENTSO-E` },
    note: `${out.note} The hours after that are what the grid operator has sent to ENTSO-E, until the metered figures are out.`,
    load: l && { rows: lrows.filter(keep), resolution: l.resolution, note: l.note },
  });
}

/* ---------------- How new ENTSO-E is for the rest of Europe, kept in KV under check:entsoe; nothing on the site or in the API uses it ---------------- */
const LOOK = { AT: '10YAT-APG------L', BA: '10YBA-JPCC-----D', BG: '10YCA-BULGARIA-R', CH: '10YCH-SWISSGRIDZ', CZ: '10YCZ-CEPS-----N', DK1: '10YDK-1--------W', DK2: '10YDK-2--------M', EE: '10Y1001A1001A39I',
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
