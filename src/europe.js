// European grid operators read since December 2026. Each reader has the same shape as those in sources.js.
// Where an operator states no licence, `licence` says so; public/js/off.js takes a country off again.
import { HOUR, iso, getJson, getRaw, fetchOk, build, localMs, localDay } from './common.js';
import { ec, ni, pa, pr, mexico, MX } from './america.js';
import { tr, japan, philippines } from './asia.js';
import { liveOf, perHour } from './live.js';

const DAY = 24 * HOUR, Q = 15 * 60e3;
const NONE = 'No licence stated by the source', NONE_COM = 'Commercial use needs written permission';
const num = (x) => (x === null || x === undefined || x === '' || Number.isNaN(Number(x)) ? null : Number(x));
// The calendar days (as [y, m, d]) of a time zone that a period touches.
function daysOf(since, until, tz) {
  const out = [], [y, m, d] = localDay(since, tz);
  for (let k = 0; ; k++) {
    const t = new Date(Date.UTC(y, m - 1, d + k)), day = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
    if (localMs(tz, ...day) >= Math.min(until, Date.now())) return out;
    out.push(day);
  }
}
const p2 = (n) => String(n).padStart(2, '0');

/* ---------------- Norway and Sweden: eSett, 15 min (hourly before 2023), per bidding zone ---------------- */
const MBA = { NO1: '10YNO_1________2', NO2: '10YNO_2________T', NO3: '10YNO_3________J', NO4: '10YNO_4________9', NO5: '10Y1001A1001A48H',
  SE1: '10Y1001A1001A44P', SE2: '10Y1001A1001A45N', SE3: '10Y1001A1001A46L', SE4: '10Y1001A1001A47J' };
const ESETT = { hydro: 'hydro', nuclear: 'nuclear', solar: 'solar', thermal: 'thermal', wind: 'wind_onshore', windOffshore: 'wind_offshore', energyStorage: 'storage', other: 'other' };
// Sweden is out the next day, Norway only once its settlement is final, about two weeks later; until then Norway comes from Elhub.
// eSett allows five requests a second, so the zones of one visitor's request (span is that request's own object) take turns.
const turns = new WeakMap();
const inTurn = (span, fn) => { const p = (turns.get(span) || Promise.resolve()).catch(() => {}).then(fn); turns.set(span, p); return p; };
export const SETTLED = 16 * DAY;
export async function nordic(span, env, zone) {
  if (zone[0] === 'N' && span.until > Date.now() - SETTLED) return elhub(span, zone);
  const { until } = span, live = until > Date.now(), since = span.since - (live ? 2 * DAY : 0); // so that the live view has its two days too
  const ask = (path) => inTurn(span, async () => {
    const url = `https://api.opendata.esett.com/${path}?${new URLSearchParams({ start: iso(since).replace('Z', '.000Z'), end: iso(until).replace('Z', '.000Z'), mba: MBA[zone] })}`;
    for (let k = 0; ; k++) {
      try { return await getJson(url); } catch (e) { if (k > 2 || !/429/.test(e.message)) throw e; await new Promise((ok) => setTimeout(ok, 1000 * (k + 1))); }
    }
  });
  const [gen, use] = await Promise.all([ask('EXP16/Volumes'), ask('EXP15/Consumption')]);
  // Energy per settlement period becomes power: the period is the distance to the next reading.
  const timed = (d) => {
    const t = d.map((r) => Date.parse(r.timestampUTC));
    return d.map((r, i) => [t[i], Math.min(HOUR, (t[i + 1] ?? 2 * t[i] - (t[i - 1] ?? t[i] - Q)) - t[i]), r]);
  };
  // eSett fills a day it has not settled yet with zeros. No zone uses that little, so those are not readings.
  const empty = new Set(use.filter((r) => r.total !== null && -r.total < 10).map((r) => Date.parse(r.timestampUTC)));
  const g = timed(gen).filter((r) => !empty.has(r[0])), l = timed(use).filter((r) => !empty.has(r[0]) && r[2].total !== null);
  const usual = l.reduce((a, r) => a + r[2].total / r[1], 0) / l.length;
  while (l.length && l.at(-1)[2].total / l.at(-1)[1] > usual / 2) l.pop(); // its last readings can still be half filled; use is below zero here
  const last = live ? Math.min(span.since - 1, g.reduce((m, r) => Math.max(m, r[0]), 0) - 2 * DAY) : -Infinity; // two days, or the whole of a longer period that is still running
  const rows = g.filter((r) => r[0] > last).flatMap(([ms, step, r]) => Object.entries(ESETT).filter(([k]) => k !== 'nuclear' || zone === 'SE3').map(([k, f]) => [ms, f, r[k] === null ? null : (r[k] * HOUR) / step]));
  const res = (x) => (x[0]?.[1] === HOUR ? 'PT1H' : 'PT15M');
  return build(rows, {
    resolution: res(g),
    source: { name: 'eSett Open Data', url: 'https://opendata.esett.com', licence: 'CC0 1.0', credit: 'eSett' },
    note: `Metered production from the Nordic imbalance settlement, published the next day.`,
    load: { rows: l.filter((r) => r[0] > last).map(([ms, step, r]) => [ms, r.total === null ? null : (-r.total * HOUR) / step]), resolution: res(l), note: 'Metered and profiled consumption.' },
  });
}

/* ---------------- Norway: Elhub, the metering hub: hourly by source and price area, through yesterday ---------------- */
// Elhub reads the clock time as Norwegian whatever offset is given, so it gets Norwegian time.
const oslo = (ms) => {
  const [y, m, d, h, mi] = localDay(ms, 'Europe/Oslo', true);
  return `${y}-${p2(m)}-${p2(d)}T${p2(h)}:${p2(mi)}:00+0${Math.round((Date.UTC(y, m - 1, d, h, mi) - ms) / HOUR)}:00`;
};
async function elhubRows(dataset, group, since, until, zone) {
  const { data } = await getJson(`https://api.elhub.no/energy-data/v0/price-areas${zone ? `/${zone}` : ''}?${new URLSearchParams({ dataset, startDate: oslo(since), endDate: oslo(until) })}`);
  return [data].flat().flatMap((a) => Object.values(a.attributes).filter(Array.isArray).flat()).map((r) => [Date.parse(r.startTime), r[group], r.quantityKwh / 1000]).filter((r) => r[0] >= since && r[0] < until);
}
const ELHUB = { hydro: 'hydro', thermal: 'thermal', wind: 'wind_onshore', solar: 'solar', other: 'other' };
const elhubFuel = (since, until, zone) => elhubRows('PRODUCTION_PER_GROUP_MBA_HOUR', 'productionGroup', since, until, zone).then((d) => d.map(([ms, g, v]) => [ms, ELHUB[g] || 'other', v]));
const ELHUB_SOURCE = { name: 'Elhub', url: 'https://elhub.no/data/', licence: 'CC BY 4.0', credit: 'Elhub' };
async function elhub(span, zone) {
  const live = span.until > Date.now(), since = span.since - (live ? 2 * DAY : 0), until = Math.min(span.until, Math.ceil(Date.now() / HOUR) * HOUR);
  const [gen, use] = await Promise.all([elhubFuel(since, until, zone), elhubRows('CONSUMPTION_PER_GROUP_MBA_HOUR', 'consumptionGroup', since, until, zone)]);
  const from = live ? Math.min(span.since - 1, gen.reduce((m, r) => Math.max(m, r[0]), 0) - 2 * DAY) : -Infinity, load = new Map();
  for (const [ms, , v] of use) if (ms > from) load.set(ms, (load.get(ms) || 0) + v);
  return build(gen.filter((r) => r[0] > from), {
    resolution: 'PT1H', source: ELHUB_SOURCE, note: 'Metered production, published the next day.',
    load: { rows: [...load], resolution: 'PT1H', note: 'Metered consumption, without grid losses.' },
  });
}

/* ---------------- Norway as a whole: Statnett, hourly and live; split by source up to where Elhub has got ---------------- */
export async function statnett(span, env) {
  const { since, until } = span, end = Math.min(until, Date.now());
  const [d, split, own] = await Promise.all([
    getJson(`https://driftsdata.statnett.no/restapi/ProductionConsumption/GetData?${new URLSearchParams({ FromInTicks: since, ToInTicks: end, Frequency: 'Hours' })}`),
    elhubFuel(since, Math.ceil(end / HOUR) * HOUR).catch((e) => { console.error('elhub', e.message); return []; }), // the live total alone is still worth showing
    liveOf('NO', span, env).then(perHour),
  ]);
  const sums = new Map(), done = split.reduce((m, r) => Math.max(m, r[0]), 0);
  for (const [ms, f, v] of split) sums.set(`${ms} ${f}`, [ms, f, (sums.get(`${ms} ${f}`)?.[2] || 0) + v]); // the five areas together
  const at = (v) => v.map((x, i) => [d.StartPointUTC + i * d.PeriodTickMs, x]).filter((r) => r[0] >= since);
  const now = own.filter(([ms]) => ms > done), mine = new Set(now.map(([ms]) => ms)); // Statnett's own split by source, for the hours Elhub does not have yet
  const fresh = now.flatMap(([ms, { load, ...o }]) => Object.entries(o).map(([f, v]) => [ms, f, v]));
  return build([...sums.values(), ...fresh, ...at(d.Production).filter((r) => r[0] > done && !mine.has(r[0])).map(([ms, x]) => [ms, 'total', x])], {
    whole: true, resolution: 'PT1H', source: { name: 'Elhub + Statnett', url: 'https://elhub.no/data/', licence: `CC BY 4.0 (Elhub) + ${NONE} (Statnett)`, credit: 'Elhub, Statnett' },
    note: 'Metered production by source (Elhub) through yesterday, then live figures from Statnett.',
    load: { rows: at(d.Consumption), resolution: 'PT1H', note: 'Production plus net imports.' },
  });
}

/* ---------------- Sweden as a whole: live from Statnett, before that the settled figures of the four zones ---------------- */
// Statnett, Norway's operator, shows Sweden's figures as Svenska kraftnät sends them, by the quarter of an hour.
export async function sweden(span, env, zones) {
  const live = span.until > Date.now(), own = await liveOf('SE', { ...span, since: span.since - (live ? DAY : 0) }, env), newest = own.at(-1)?.[0];
  const from = live && newest ? Math.min(span.since, newest - 2 * DAY) : span.since, old = own.length && own[0][0] <= from + HOUR ? null : await zones(); // two full days of live figures need nothing else
  const settled = old ? Math.max(0, ...old.t.map((x) => Date.parse(x))) : from - 1, fresh = own.filter(([ms]) => ms > settled);
  if (!fresh.length) return old;
  const keep = (ms) => ms > from - 1, rows = fresh.filter(([ms]) => keep(ms)).flatMap(([ms, { load, ...o }]) => Object.entries(o).map(([f, v]) => [ms, f, v])), lrows = fresh.filter(([ms]) => keep(ms)).map(([ms, o]) => [ms, o.load]);
  if (old) {
    for (const [f, v] of Object.entries(old.series)) v.forEach((x, i) => { const ms = Date.parse(old.t[i]); if (keep(ms)) rows.push([ms, f, x]); });
    old.load?.t.forEach((x, i) => { const ms = Date.parse(x); if (keep(ms) && ms <= settled) lrows.push([ms, old.load.mw[i]]); });
  }
  return build(rows, {
    whole: true, resolution: 'PT15M', source: { name: old ? 'eSett + Statnett' : 'Statnett', url: 'https://www.statnett.no/en/for-stakeholders-in-the-power-industry/data-from-the-power-system/', licence: old ? `CC0 1.0 (eSett) + ${NONE} (Statnett)` : NONE, credit: old ? 'eSett, Statnett' : 'Statnett' },
    note: 'Live figures from Statnett, collected by GridTrackr since 27 December 2026; settled figures from eSett before that. Live, solar and heat and power plants are in other.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Consumption.' },
  });
}

/* ---------------- Estonia: Elering, 15 min ---------------- */
// What Elering calls renewable is wind alone (the same as its wind at ENTSO-E and Eurostat). Solar comes once a day: until then it is taken to be as the day before.
export async function ee({ since, until }) {
  const early = until > Date.now() - 2 * DAY ? since - 2 * DAY : since;
  const q = new URLSearchParams({ start: iso(early).replace('Z', '.000Z'), end: iso(until).replace('Z', '.000Z') });
  const d = (await getJson(`https://dashboard.elering.ee/api/system/with-plan?${q}`)).data.real;
  const rows = [], lrows = [], sun = new Map(d.map((r) => [r.timestamp * 1000, num(r.solar_energy_production)])), guess = [];
  for (const r of d) {
    const ms = r.timestamp * 1000, all = num(r.production), wind = num(r.production_renewable);
    if (ms < since) continue;
    lrows.push([ms, num(r.consumption)]);
    if (all === null || wind === null) continue;
    let solar = sun.get(ms) ?? null;
    if (solar === null) {
      solar = sun.get(ms - DAY) ?? sun.get(ms - 2 * DAY) ?? null;
      if (solar !== null) guess.push([ms, solar = Math.min(solar, Math.max(0, all - wind))]);
    }
    rows.push([ms, 'wind', wind], [ms, 'solar', solar], [ms, 'rest', Math.max(0, all - wind - (solar ?? 0))]);
  }
  const res = d.length > 1 && d[1].timestamp - d[0].timestamp === 3600 ? 'PT1H' : 'PT15M';
  return build(rows, {
    resolution: res, source: { name: 'Elering Live', url: 'https://dashboard.elering.ee', licence: NONE, credit: 'Elering' },
    note: 'Wind and solar are measured, the rest is one figure, mostly oil shale and biomass. Solar is published once a day.',
    ...(guess.some(([, v]) => v > 0) && { est: ['solar'], est_method: [{ fuels: ['solar'], how: 'Measured solar; where it is not out yet, the solar measured at the same time the day before', sources: [{ name: 'Elering', url: 'https://dashboard.elering.ee' }],
      forecast: { resolution: res, t: guess.map(([ms]) => iso(ms)), mw: guess.map(([, v]) => v), label: 'Day before', text: 'taken from the same time the day before, until its measured solar is out' } }] }),
    load: { rows: lrows, resolution: res, note: 'Consumption.' },
  });
}

/* ---------------- Poland: PSE, 15 min, since 14 June 2024 ---------------- */
// PSE names the fuels by their ENTSO-E codes. B03 is gas made from coal, B15 other renewables, B20 other, B25 storage.
const PSE = { B01: 'biomass', B02: 'lignite', B03: 'gas', B04: 'gas', B05: 'coal', B06: 'oil', B10: 'pumped_storage', B11: 'hydro', B12: 'hydro', B14: 'nuclear', B15: 'other', B16: 'solar', B17: 'waste', B18: 'wind_offshore', B19: 'wind_onshore', B20: 'other', B25: 'storage' };
export async function pl({ since, until }) {
  const day = (ms) => localDay(ms, 'Europe/Warsaw').map(p2).join('-');
  const q = (fields, most) => `$select=dtime_utc,${fields}&$filter=business_date ge '${day(since)}' and business_date le '${day(Math.min(until, Date.now()))}'&$first=${most}`.replace(/ /g, '%20').replace(/'/g, '%27');
  const [gen, demand] = await Promise.all([getJson(`https://api.raporty.pse.pl/api/his-gen-pal?${q('alias_entsoe,value', 20000)}`), getJson(`https://api.raporty.pse.pl/api/his-wlk-cal?${q('demand,wi', 1000)}`)]);
  const at = (r) => Date.parse(r.dtime_utc.replace(' ', 'T') + 'Z') - Q, sums = new Map(), lrows = []; // stamped with the end of the quarter hour
  for (const r of gen.value) {
    const ms = at(r), f = PSE[r.alias_entsoe] || 'other', v = r.value === null ? NaN : Number(String(r.value).replace(',', '.'));
    if (ms < since || ms >= until || Number.isNaN(v)) continue;
    if (!sums.has(ms)) sums.set(ms, {});
    sums.get(ms)[f] = (sums.get(ms)[f] || 0) + v;
  }
  // The list by fuel has the wind onshore only; the other report has all wind, so the rest of it is at sea: nothing before July 2026.
  for (const r of demand.value) { const o = sums.get(at(r)), all = num(r.wi); if (at(r) >= Date.UTC(2026, 6, 1) && o && all !== null && o.wind_onshore != null && o.wind_offshore == null) o.wind_offshore = Math.max(0, all - o.wind_onshore); }
  // That report can come a little later, so the newest quarters wait for it, two hours at most: without it the wind at sea would be missing.
  const newest = Math.max(...sums.keys());
  for (let ms = newest; ms > newest - 2 * HOUR && ms >= Date.UTC(2026, 6, 1) && sums.has(ms) && sums.get(ms).wind_offshore == null; ms -= Q) sums.delete(ms);
  const rows = [...sums].flatMap(([ms, o]) => Object.entries(o).map(([f, v]) => [ms, f, v]));
  for (const r of demand.value) if (r.demand !== null && at(r) >= since && at(r) < until) lrows.push([at(r), r.demand]);
  return build(rows, {
    resolution: 'PT15M', source: { name: 'PSE Raporty', url: 'https://raporty.pse.pl', licence: NONE, credit: 'PSE' },
    note: 'Gas includes gas made from coal. Other is what PSE calls other and other renewable.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Demand in the Polish power system.' },
  });
}

/* ---------------- Czech Republic: ČEPS, 15 min ---------------- */
const CEPS = { TPP: 'thermal', CCGT: 'gas', NPP: 'nuclear', HPP: 'hydro', PsPP: 'pumped_storage', AltPP: 'other', ApPP: 'other', WPP: 'wind', PVPP: 'solar' };
export async function cz({ since, until }) {
  const at = (ms) => { const [y, m, d, h, mi] = localDay(ms, 'Europe/Prague', true).map(p2); return `${y}-${m}-${d}T${h}:${mi}:00`; };
  const ask = async (method, extra = '') => {
    const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="https://www.ceps.cz/CepsData/"><dateFrom>${at(since)}</dateFrom><dateTo>${at(Math.min(until, Date.now()))}</dateTo><agregation>QH</agregation><function>AVG</function><version>RT</version>${extra}</${method}></soap:Body></soap:Envelope>`;
    const s = await (await fetchOk('https://www.ceps.cz/_layouts/CepsData.asmx', { method: 'POST', body, headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `"https://www.ceps.cz/CepsData/${method}"` } })).text();
    const names = Object.fromEntries([...s.matchAll(/<serie id="(\w+)" name="([^"\[]+?) *\[/g)].map((m) => [m[1], m[2]]));
    return [...s.matchAll(/<item date="([^"]+)"([^>]*)>/g)].map((m) => [Date.parse(m[1]), Object.fromEntries([...m[2].matchAll(/(\w+)="([^"]*)"/g)].map((v) => [names[v[1]], num(v[2])]))]);
  };
  const [gen, load] = await Promise.all([ask('Generation', '<para1>all</para1>'), ask('Load')]);
  return build(gen.flatMap(([ms, o]) => Object.entries(o).map(([k, v]) => [ms, CEPS[k] || 'other', v])), {
    resolution: 'PT15M', source: { name: 'ČEPS', url: 'https://www.ceps.cz/en/all-data', licence: NONE, credit: 'ČEPS' },
    note: 'Real-time values. Thermal is steam power plants, mostly lignite.',
    load: { rows: load.map(([ms, o]) => [ms, o.Load ?? null]), resolution: 'PT15M', note: 'Load without pumping.' },
  });
}

/* ---------------- Hungary: MAVIR, 15 min ---------------- */
const MAVIR = { 'Nukleáris': 'nuclear', 'Barnakőszén': 'lignite', 'Feketekőszén': 'coal', 'Gáz': 'gas', 'Olaj': 'oil', 'Szárazföldi szél': 'wind', 'Biomassza': 'biomass', 'Szemétégető': 'other',
  'Folyóvizes': 'hydro', 'Víztározós': 'hydro', 'Egyéb': 'other', 'Ipari PV': 'solar', 'SCTE PV': 'solar', 'HMKE PV': 'solar' };
// The first sheet of a small Excel file, as rows of cells. An .xlsx file is a zip of XML files.
// One file inside a zip, as text; empty when it is not there.
async function inZip(buf, name) {
  const v = new DataView(buf), b = new Uint8Array(buf);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('The source sent no spreadsheet');
  for (let p = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); n--;) {
    const len = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true), size = v.getUint32(p + 20, true);
    if (new TextDecoder().decode(b.subarray(p + 46, p + 46 + len)) === name) {
      const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), part = b.subarray(from, from + size);
      return v.getUint16(p + 10, true) ? new Response(new Blob([part]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : new TextDecoder().decode(part);
    }
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return '';
}
async function sheet(buf) {
  const text = async (name) => (await inZip(buf, name)).replace(/<(\/?)x:/g, '<$1'); // some programs write <x:row> for <row>
  const strip = (s) => s.replace(/<[^>]+>/g, '');
  const shared = [...(await text('xl/sharedStrings.xml')).matchAll(/<si>(.*?)<\/si>/gs)].map((m) => strip(m[1]));
  const col = (r) => [...r.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  return [...(await text('xl/worksheets/sheet1.xml')).matchAll(/<row[^>]*>(.*?)<\/row>/gs)].map((r) => {
    const out = [];
    for (const m of r[1].matchAll(/<c ([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) out[col(m[1].match(/r="(\w+)"/)[1])] = /t="s"/.test(m[1]) ? shared[strip(m[2] || '')] : strip(m[2] || '');
    return out;
  });
}
export async function hu({ since, until }) {
  const q = new URLSearchParams({ exportType: 'xlsx', fromTime: since, toTime: Math.min(until, Date.now()), periodType: 'min', period: 15 });
  const [head, ...body] = await sheet(await getRaw(`https://rtdwweb.mavir.hu/rtdwweb/webuser/chart/20002/export?${q}`));
  const fuel = head.map((h) => Object.entries(MAVIR).find(([k]) => h?.startsWith(k))?.[1]), use = head.indexOf('Teljes terhelés'), net = head.findIndex((h) => h?.startsWith('Nettó rendszerterhelés tény')); // the total starts in 2025; the net load before it leaves out rooftop solar, as the production does
  const rows = [], lrows = [];
  for (const r of body) {
    const m = r[0]?.match(/(\d+)\.(\d+)\.(\d+) (\d+:\d+:\d+) ([+-]\d\d)(\d\d)/);
    if (!m) continue;
    const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}${m[5]}:${m[6]}`) - Q; // stamped with the end of the quarter hour
    lrows.push([ms, num(r[use]) ?? num(r[net])]);
    fuel.forEach((f, i) => { if (f) rows.push([ms, f, num(r[i])]); });
  }
  return build(rows, {
    resolution: 'PT15M', source: { name: 'MAVIR', url: 'https://www.mavir.hu', licence: NONE, credit: 'MAVIR' },
    note: 'Operational measurements, net. Solar includes household and small plants, which MAVIR estimates.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Total system load.' },
  });
}

/* ---------------- Slovenia: ELES, hourly ---------------- */
export async function si({ since, until }) {
  const url = 'https://www.eles.si/en/load-and-generation', F = 'dnn$ctr1613$View$ctl00$', tz = 'Europe/Ljubljana';
  const first = await getRaw(url, 'text');
  const un = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const form = Object.fromEntries([...first.matchAll(/<input type="hidden" name="([^"]+)"[^>]*?value="([^"]*)"/g)].map((m) => [m[1], un(m[2])]));
  const shown = first.match(/pckDate" type="text"[^>]*value="([\d.]+)"/)?.[1];
  const rows = [], lrows = [];
  await Promise.all(daysOf(since, until, tz).map(async ([y, m, d]) => {
    const date = `${p2(m)}.${p2(d)}.${y}`;
    const page = date === shown ? first : await (await fetchOk(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, __EVENTTARGET: `${F}btn_ShowTimedData`, [`${F}pckDate`]: date }).toString() })).text();
    // One slot per hour on the clock, so the hour skipped in spring is an empty slot.
    const at = Array.from({ length: 24 }, (_, i) => localMs(tz, y, m, d, i)).map((ms, i) => (localDay(ms, tz, true)[3] === i ? ms : null));
    for (const [, name, vals] of page.matchAll(/name: *"([^"]+)",\s*data: *\[([^\]]*)\]/g)) {
      const f = { HYDRO: 'hydro', THERMO: 'thermal', NPP: 'nuclear' }[name.trim()], use = name === 'ACTUAL LOAD';
      if (f || use) vals.split(',').forEach((x, i) => { if (at[i] && num(x) !== null) (use ? lrows.push([at[i], num(x)]) : rows.push([at[i], f, num(x)])); });
    }
  }));
  return build(rows.filter((r) => r[0] >= since), {
    resolution: 'PT1H', source: { name: 'ELES', url, licence: NONE, credit: 'ELES' },
    note: 'Plants on the transmission grid; small solar and other local plants are not included.',
    load: { rows: lrows.filter((r) => r[0] >= since), resolution: 'PT1H', note: 'Load on the transmission grid.' },
  });
}

/* ---------------- Bulgaria: ESO, hourly; load for the last ten days ---------------- */
const ESO = { 'АЕЦ': 'nuclear', 'Кондензационни ТЕЦ': 'thermal', 'Топлофикационни ТЕЦ': 'thermal', 'Заводски ТЕЦ': 'thermal', 'ВЕЦ': 'hydro', 'Малки ВЕЦ': 'hydro', 'ВяЕЦ': 'wind', 'ФЕЦ': 'solar', 'Био ЕЦ': 'biomass', 'ССЕБ - разреждане': 'storage' };
export async function bg({ since, until }) {
  const rows = [], lrows = [];
  // One list per day: the last ten days as measured, then (today left out) the forecast for the next nine.
  const load = Date.now() - since > 11 * 24 * HOUR ? null : getRaw('https://www.eso.bg/api/load_plus_forecast.json.php', 'text').then((s) => {
    for (const { name, data } of JSON.parse(s)) {
      const [d, m, y] = name.split('.').map(Number), at = Array.from({ length: 24 }, (_, i) => localMs('Europe/Sofia', y, m, d, i));
      if (data.length !== 24 || localMs('Europe/Sofia', y, m, d + 1) > Date.now()) continue;
      data.forEach((v, i) => { if (num(v) !== null && at[i] >= since && at[i] < until) lrows.push([at[i], num(v)]); });
    }
  }).catch(() => {}); // generation is shown without it
  await Promise.all(daysOf(since, until, 'Europe/Sofia').map(async ([y, m, d]) => {
    const page = await getRaw(`https://www.eso.bg/doc/?generation_per_day&date=${p2(d)}.${p2(m)}.${y}`, 'text');
    const t = page.match(/xValues = \[([\d,]*)\]/)?.[1]?.split(',').map(Number) || [];
    t.forEach((x, i) => { if (x === t[i + 1]) t[i] -= HOUR; }); // in autumn the page gives both hours from 3 to 4 the same stamp
    for (const [, name, vals] of page.matchAll(/name: '([^']+)', y: \[([^\]]*)\]/g)) vals.split(',').forEach((x, i) => { if (t[i] >= since && num(x) !== null) rows.push([t[i], ESO[name] || 'other', num(x)]); });
  }));
  await load;
  return build(rows, {
    resolution: 'PT1H', source: { name: 'ESO', url: 'https://www.eso.bg/doc/?generation_per_day', licence: NONE, credit: 'ESO (Electricity System Operator, Bulgaria)' },
    note: 'Thermal is condensing, district heating and factory plants together. Load is published for the last ten days only.',
    ...(lrows.length && { load: { rows: lrows, resolution: 'PT1H', note: 'Measured load, up to yesterday.' } }),
  });
}

/* ---------------- Italy: Terna, generation by fuel for the whole country, load ---------------- */
// A key may ask once a second and 300 times a day, so visitors never reach Terna: a timer reads it every half hour (5 calls, 240 a day)
// into one KV entry per month, `it:YYYY-MM` = { g: { ms: { fuel: MW } }, l: { ms: MW }, step }. Each run also fetches one older month,
// until Terna has nothing older. An entry's metadata says whether its month was read from the start (full) and how many readings it has (n).
const TERNA = { Thermal: 'thermal', Hydro: 'hydro', Wind: 'wind', Photovoltaic: 'solar', Geothermal: 'geothermal', 'Self-consumption': 'other' };
// Its load also comes by market zone; generation does not. Kept in the same months, as z: { ms: [MW in the order below] }.
export const IT_ZONES = { North: 'NORD', 'Centre-North': 'CNOR', 'Centre-South': 'CSUD', South: 'SUD', Calabria: 'CALA', Sicily: 'SICI', Sardinia: 'SARD' };
const monthOf = (y, m) => `it:${y}-${p2(m)}`, pause = () => new Promise((r) => setTimeout(r, 1100));
const stepOf = (times) => { const t = [...new Set(times)].sort((a, b) => a - b); return t.length < 2 ? HOUR : t.slice(1).reduce((least, x, i) => Math.min(least, x - t[i]), HOUR); };
// Everything from one Italian day to another, both as [y, m, d], sorted into months.
// zones: whether to ask for the market zones too. If Terna will not have that, the country is asked for on its own, and zoned says so.
async function ternaRead(token, first, last, zones = true) {
  const day = ([y, m, d]) => `${p2(d)}/${p2(m)}/${y}`, val = (x) => num(typeof x === 'string' ? x.trim().replace(',', '.') : x);
  const ask = async (path, name) => {
    await pause();
    const q = new URLSearchParams({ dateFrom: day(first), dateTo: day(last) });
    const text = await (await fetchOk(`https://api.terna.it${path}${q}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } })).text();
    return (text.trim() && JSON.parse(text)[name]) || []; // empty when nothing is out yet
  };
  const at = (r) => Date.parse(`${r.date.replace(' ', 'T')}${r.date_offset}`), months = {};
  const put = (r) => (months[`it:${r.date.slice(0, 7)}`] ||= { g: {}, l: {}, step: HOUR });
  const gen = await ask('/generation/v2.0/actual-generation?', 'actual_generation'), step = stepOf(gen.map(at));
  for (const r of gen) {
    const v = val(r.actual_generation_GWh), f = TERNA[r.primary_source] || 'other';
    if (v === null) continue;
    const o = put(r), x = (o.g[at(r)] ||= {});
    o.step = step; x[f] = Math.round(((x[f] || 0) + v * 1000) * 10) / 10; // called GWh, but a quarter-hour's figure is already the power over it (GW)
  }
  const use = (names) => ask(`/load/v2.0/total-load?${names.map((z) => `biddingZone=${encodeURIComponent(z)}`).join('&')}&`, 'total_load'), parts = {}; // { ms: { month, Italy: MW, NORD: MW, ... } }
  let rows = zones ? await use(['Italy', ...Object.keys(IT_ZONES)]).catch((e) => { console.error('Terna zones', e.message); return []; }) : [];
  const zoned = rows.some((r) => IT_ZONES[r.bidding_zone]);
  if (!rows.some((r) => r.bidding_zone === 'Italy')) rows = await use(['Italy']);
  for (const r of rows) {
    const v = val(r.total_load_MW), name = IT_ZONES[r.bidding_zone] || (zoned && r.bidding_zone !== 'Italy' ? null : 'Italy');
    if (!v || !name) continue;
    if (name === 'Italy') put(r).l[at(r)] = Math.round(v * 10) / 10;
    (parts[at(r)] ||= { month: `it:${r.date.slice(0, 7)}` })[name] = Math.round(v * 10) / 10;
  }
  // The seven zones are kept only for moments at which they add up to the country.
  const codes = Object.values(IT_ZONES);
  let odd = 0;
  for (const [ms, { month, Italy, ...z }] of Object.entries(zoned ? parts : {})) {
    if (codes.every((c) => z[c] > 0) && Italy && Math.abs(codes.reduce((a, c) => a + z[c], 0) - Italy) <= 0.01 * Italy) ((months[month] ||= { g: {}, l: {}, step }).z ||= {})[ms] = codes.map((c) => z[c]);
    else odd++;
  }
  if (odd) console.error('Terna: zones that do not add up to Italy, or are incomplete, at', odd, 'moments'); // before 2021 the zones were others
  return { months, zoned };
}
export async function collectIT(env) {
  if (!env.TERNA_KEY || !env.TERNA_SECRET) return;
  const have = Object.fromEntries((await env.GT.list({ prefix: 'it:' })).keys.map((k) => [k.name, k.metadata || {}]));
  if (new Date().getUTCMinutes() % (Object.keys(have).length ? 30 : 10) >= 5) return; // more often until the first success
  const r = await fetch('https://api.terna.it/public-api/access-token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.TERNA_KEY.trim(), client_secret: env.TERNA_SECRET.trim() }).toString() });
  if (!r.ok) throw new Error(`Terna gave no token: ${r.status} ${r.headers.get('x-mashery-error-code') || ''} ${(await r.text()).replace(/<[^>]+>|\s+/g, ' ').slice(0, 200)}`);
  const token = (await r.json()).access_token;
  const save = async (key, got, full, zoned) => {
    const { value: old, metadata } = await env.GT.getWithMetadata(key, 'json'), now = { g: { ...old?.g, ...got.g }, l: { ...old?.l, ...got.l }, z: { ...old?.z, ...got.z }, step: got.step }, text = JSON.stringify(now);
    if (full && !(metadata?.full && (metadata.zones || !zoned)) || text !== JSON.stringify(old)) await env.GT.put(key, text, { metadata: { full: full || !!metadata?.full, zones: (full && zoned) || !!metadata?.zones, n: Object.keys(now.g).length } }); // zones: read since the zones were added
  };
  const today = localDay(Date.now(), 'Europe/Rome'), [y, m] = today;
  // The newest days, or the month from its start when it is new. Two days back, as the last hours of a day come out after midnight.
  const month = monthOf(y, m), whole = !(have[month]?.full && have[month].zones), back = localDay(Date.now() - 2 * DAY, 'Europe/Rome');
  const { months, zoned } = await ternaRead(token, whole && back[1] === m ? [y, m, 1] : back, today);
  for (const [key, got] of Object.entries(months)) await save(key, got, key === month && whole, zoned);
  // One older month.
  for (let k = 1; k <= 240; k++) {
    const d = new Date(Date.UTC(y, m - 1 - k, 1)), Y = d.getUTCFullYear(), M = d.getUTCMonth() + 1, key = monthOf(Y, M);
    if (have[key]?.full && !have[key].n) return;
    if (have[key]?.full && (have[key].zones || !zoned)) continue;
    const older = await ternaRead(token, [Y, M, 1], [Y, M, new Date(Date.UTC(Y, M, 0)).getUTCDate()], zoned);
    await save(key, older.months[key] || { g: {}, l: {}, step: HOUR }, true, older.zoned);
    return;
  }
}
export async function it({ since, until }, env) {
  if (!env?.GT) throw Object.assign(new Error('European data store not set up yet'), { status: 503 });
  const keys = [...new Set(daysOf(since, until, 'Europe/Rome').map(([y, m]) => monthOf(y, m)))], rows = [], lrows = [], inside = (ms) => ms >= since && ms < until;
  let step = Q;
  for (const month of await Promise.all(keys.map((k) => env.GT.get(k, 'json')))) if (month) {
    step = Math.max(step, month.step);
    for (const [k, o] of Object.entries(month.g)) if (inside(Number(k))) for (const [f, v] of Object.entries(o)) rows.push([Number(k), f, v]);
    for (const [k, v] of Object.entries(month.l)) if (inside(Number(k))) lrows.push([Number(k), v]);
  }
  const name = (ms) => (ms === Q ? 'PT15M' : 'PT1H');
  return build(rows, {
    resolution: name(step), source: { name: 'Terna', url: 'https://developer.terna.it/', licence: NONE, credit: 'Terna' },
    note: 'Net generation. Other is power used on site by its producers.',
    load: { rows: lrows, resolution: name(stepOf(lrows.map((r) => r[0]))), note: 'Total load.' },
  });
}

// The load of one market zone.
export async function itZone({ since, until }, env, code) {
  if (!env?.GT) throw Object.assign(new Error('European data store not set up yet'), { status: 503 });
  const keys = [...new Set(daysOf(since, until, 'Europe/Rome').map(([y, m]) => monthOf(y, m)))], k = Object.values(IT_ZONES).indexOf(code);
  const lrows = (await Promise.all(keys.map((x) => env.GT.get(x, 'json')))).flatMap((month) => Object.entries(month?.z || {}).map(([ms, v]) => [Number(ms), v[k]])).filter(([ms]) => ms >= since && ms < until);
  return loadOnly(lrows, stepOf(lrows.map((r) => r[0])) === Q ? 'PT15M' : 'PT1H', { name: 'Terna', url: 'https://developer.terna.it/', licence: NONE, credit: 'Terna' }, 'Terna does not split generation by zone.', 'Total load of the zone.');
}
function loadOnly(rows, resolution, source, note, about) {
  const out = build([], { resolution, source, note, load: { rows, resolution, note: about } });
  return { ...out, t: out.load.t };
}

/* ---------------- Serbia: EMS, load by the hour; Montenegro: CGES, load every five minutes ---------------- */
// Generation by fuel comes from Eurostat by month (scripts/slow/europe.py).
const RS_ALONE = Date.UTC(2020, 11, 15, 23); // until then EMS's figures took in Kosovo, some 700 MW
export async function rs({ since, until }) {
  const tz = 'Europe/Belgrade', rows = [];
  since = Math.max(since, RS_ALONE);
  await Promise.all(daysOf(since, Math.min(until, Date.now()), tz).map(async ([y, m, d]) => {
    const got = await getJson(`https://transparency.ems.rs/balanceareaprofile/aload/get_results.php?day=${y}-${p2(m)}-${p2(d)}`);
    const list = got[0]?.time ? got.map((r) => [Number(r.time.slice(11, 13)), Number(r.value)]) : Object.entries(got[0] || {}).map(([k, v]) => [Number(k.slice(1)) - 1, Number(v)]);
    const start = localMs(tz, y, m, d), hours = Math.round((localMs(tz, y, m, d + 1) - start) / HOUR);
    for (const [h, v] of list) {
      if (!(v > 0) || (hours === 23 && h === 2)) continue; // the hour that is skipped in March
      if (hours === 25 && h === 2) { rows.push([start + 2 * HOUR, v / 2], [start + 3 * HOUR, v / 2]); continue; } // both hours of October's change are in one figure
      rows.push([start + (h + (hours === 25 && h > 2 ? 1 : hours === 23 && h > 2 ? -1 : 0)) * HOUR, v]);
    }
  }));
  return loadOnly(rows.filter(([ms]) => ms >= since && ms < until), 'PT1H', { name: 'EMS (Serbia)', url: 'https://transparency.ems.rs/balanceareaprofile/aload/aload.php', licence: NONE, credit: 'Elektromreža Srbije' }, 'Load only: EMS does not publish generation.', 'Realised load of the Serbian system.');
}
export async function me({ since, until }) {
  const tz = 'Europe/Podgorica', rows = [];
  await Promise.all(daysOf(since, Math.min(until, Date.now()), tz).map(async ([y, m, d]) => {
    const { ostvarena } = await getJson(`https://cges.me/en/wp-json/cges/v1/scada-chart-data?date=${y}-${p2(m)}-${p2(d)}`);
    const start = localMs(tz, y, m, d), hours = Math.round((localMs(tz, y, m, d + 1) - start) / HOUR);
    ostvarena.forEach((r, h) => {
      if (hours !== 24 && h === 2) return; // the hour of the clock change is not clear in its file
      const at = start + (h + (h > 2 ? hours - 24 : 0)) * HOUR;
      r.slice(0, 12).forEach((v, i) => { if (Number(v) > 0) rows.push([at + i * 300e3, Number(v)]); }); // the thirteenth figure is the hour's average
    });
  }));
  return loadOnly(rows.filter(([ms]) => ms >= since && ms < until), 'PT5M', { name: 'CGES (Montenegro)', url: 'https://cges.me/en/sistem-uzivo/web-konzum/', licence: NONE, credit: 'Crnogorski elektroprenosni sistem' }, 'Load only: CGES does not publish generation.', 'Realised load of the Montenegrin system.');
}

/* ---------------- Portugal: REN's open data service, a quarter of an hour, the day after ---------------- */
// Hydro has the pumped storage plants in it. What REN calls other thermal is some 20 MW.
const REN = { Hydro: 'hydro', Solar: 'solar', Wind: 'wind', 'Natural Gas': 'gas', 'Other Thermal': 'other', Biomass: 'biomass', Coal: 'coal', Wave: 'other', 'Battery Injection': 'storage' };
export async function pt({ since, until }) {
  const live = until > Date.now() - HOUR, tz = 'Europe/Lisbon', rows = [], lrows = [];
  await Promise.all(daysOf(live ? since - 2 * DAY : since, Math.min(until, Date.now()), tz).map(async (day) => {
    const url = `https://servicebus.ren.pt/datahubapi/electricity/ElectricityProductionBreakdownDaily?culture=en-US&date=${day[0]}-${p2(day[1])}-${p2(day[2])}`;
    const text = await getRaw(url, 'text').catch((e) => { if (e.message.endsWith(' 404')) return null; throw e; }); // a day that is not out yet
    if (!text) return;
    const { series } = JSON.parse(text.replace(/^\uFEFF/, '')), start = localMs(tz, ...day), n = Math.round((localMs(tz, day[0], day[1], day[2] + 1) - start) / Q);
    for (const { name, data } of series) {
      const f = name === 'Consumption' ? 'load' : REN[name];
      if (!f || data.length !== n) continue;
      data.forEach((v, i) => { if (num(v) !== null) (f === 'load' ? lrows.push([start + i * Q, v]) : rows.push([start + i * Q, f, v])); });
    }
  }));
  const first = live ? Math.max(...lrows.map((r) => r[0])) - 48 * HOUR + 1 : since, keep = ([ms]) => ms >= first && ms < until;
  return build(rows.filter(keep), { resolution: 'PT15M', source: { name: 'REN', url: 'https://datahub.ren.pt/en/electricity/', licence: NONE, credit: 'REN – Redes Energéticas Nacionais' }, note: 'Mainland Portugal, out the next day. Hydro includes pumped storage.',
    load: { rows: lrows.filter(keep), resolution: 'PT15M', note: 'Consumption of mainland Portugal, without pumping.' } });
}

/* ---------------- Spain: Red Eléctrica (REE), the peninsula, every five minutes, a few minutes old ---------------- */
// hid is all hydro less pumping (conb, below zero); turb is what pumped storage gives back. vap is the Aboño plant, which has burned gas since July 2025.
// Demand and solFot (panels) take in the solar power used on site; sol is what reaches the grid, solar thermal (solTer) included. The difference is taken off the demand, as ENTSO-E has it.
export async function es({ since, until }) {
  const tz = 'Europe/Madrid', rows = [], lrows = [];
  await Promise.all(daysOf(since, Math.min(until, Date.now()), tz).map(async (d) => {
    const date = `${d[0]}-${p2(d[1])}-${p2(d[2])}`, start = localMs(tz, ...d), hours = Math.round((localMs(tz, d[0], d[1], d[2] + 1) - start) / HOUR);
    const text = await getRaw(`https://demanda.ree.es/WSvisionaMovilesPeninsulaRest/resources/demandaGeneracionPeninsula?curva=DEMANDAAU&fecha=${date}`, 'text');
    for (const r of JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).valoresHorariosGeneracion || []) { // it comes wrapped in null(…)
      const at = /^(\S+) (\d+)([AB]?):(\d\d)$/.exec(r.ts), h = Number(at?.[2]), x = (k) => num(r[k]) || 0;
      if (at?.[1] !== date || !(x('dem') > 0)) continue; // each file also has the last hours of the day before
      const ms = start + (h + (at[3] === 'B' || (hours === 25 && h > 2) ? 1 : hours === 23 && h > 2 ? -1 : 0)) * HOUR + Number(at[4]) * 60e3; // in October the hour comes twice, as 2A and 2B
      if (ms < since || ms >= until || ms > Date.now()) continue;
      const put = (f, v) => rows.push([ms, f, Math.max(0, v)]);
      put('wind', x('eol')); put('nuclear', x('nuc')); put('coal', x('car')); put('gas', x('cc') + x('vap')); put('oil', x('gf')); put('solar', x('sol')); put('biomass', x('bio')); put('other', x('cogenResto'));
      put('hydro', x('hid') - x('conb') - x('turb')); put('pumped_storage', x('turb')); put('storage', x('bat'));
      lrows.push([ms, x('dem') - Math.max(0, x('solFot') + x('solTer') - x('sol'))]);
    }
  }));
  return build(rows, { resolution: 'PT5M', source: { name: 'Red Eléctrica', url: 'https://demanda.ree.es/visiona/peninsula/demandaau/total', licence: NONE_COM, credit: 'Red Eléctrica de España' }, note: 'Mainland Spain.',
    load: { rows: lrows, resolution: 'PT5M', note: 'Demand of mainland Spain, without solar power used on site.' } });
}

/* ---------------- Slovakia: OKTE, metered consumption, a quarter of an hour, the day after ---------------- */
// Generation by fuel comes from Eurostat by month (scripts/slow/europe.py).
export async function sk({ since, until }) {
  const live = until > Date.now() - HOUR, tz = 'Europe/Bratislava', rows = [], days = daysOf(live ? since - 2 * DAY : since, Math.min(until, Date.now()), tz), date = (d) => `${d[0]}-${p2(d[1])}-${p2(d[2])}`;
  for (const { date: at, periods } of await getJson(`https://iszo.okte.sk/api/v1/SystemImbalance?evaluationtype=preliminarydaily&datefrom=${date(days[0])}&dateto=${date(days.at(-1))}`)) {
    const [y, m, d] = at.slice(0, 10).split('-').map(Number), start = localMs(tz, y, m, d);
    if (periods.length === Math.round((localMs(tz, y, m, d + 1) - start) / Q)) periods.forEach((p, i) => { if (p.tmc > 0) rows.push([start + i * Q, p.tmc * 4]); }); // MWh in a quarter of an hour
  }
  const first = live ? Math.max(...rows.map((r) => r[0])) - 48 * HOUR + 1 : since;
  return loadOnly(rows.filter(([ms]) => ms >= first && ms < until), 'PT15M', { name: 'OKTE', url: 'https://iszo.okte.sk/', licence: 'All rights reserved', credit: 'OKTE, a.s.' }, 'Load only, out the next day.', 'Metered consumption of the Slovak system.');
}

/* ---------------- Collected by our own timer: operators that only show the current figures ---------------- */
// Kept in KV as one entry per UTC day: { RO: { ms: { fuel: MW, load: MW } }, ... }.
const EDF = { photovoltaique: 'solar', eolien: 'wind', hydraulique: 'hydro', micro_hydro: 'hydro', bioenergies: 'biomass', geothermie: 'geothermal', charbon: 'coal', diesel: 'oil', moteur_diesel: 'oil',
  moteurs_diesels: 'oil', turbines_combustion: 'oil', tac: 'oil', stockage: 'storage', solde_stockage: 'storage' };
// Georgia's grid company puts up a small file every three minutes, named by Georgia's clock (UTC+4), and keeps them for about four weeks. Its heat and power plants burn gas.
const GSE = { HydroPP: 'hydro', ThermoPP: 'gas', WindPP: 'wind', SPP: 'solar', Moxmareb: 'load' };
async function gse(times) { // moments in ms, on a quarter of an hour
  const got = await Promise.all(times.map(async (ms) => {
    const [d, h] = iso(ms + 4 * HOUR).split('T');
    try {
      const x = await getRaw(`https://admin.gse.com.ge/storage/uploads/fact/GSE_EXPORT_NEW_PERIOD_03M_${d.split('-').reverse().join('')}_${h.slice(0, 5).replace(':', '')}.XML`, 'text');
      return [ms, Object.fromEntries([...x.matchAll(/B1='AllGeorg' B2='(\w+)'[^>]*VALUE='([-\d.]+)'/g)].flatMap(([, k, v]) => (GSE[k] ? [[GSE[k], Math.max(0, Number(v))]] : [])))];
    } catch { return null; } // not there (yet)
  }));
  return got.filter((r) => r?.[1].load && r[1].hydro !== undefined);
}
const COLLECT = {
  EC: ec, NI: ni, PA: pa, TR: tr,
  async AX() { // Kraftnät Åland's chart: the last 24 hours, a value each quarter, on Finnish time. The other lines are cables to Sweden and Finland.
    const s = await getRaw('https://grafik.kraftnat.ax/grafer/tot_inm_24h_15.php', 'text'), out = {}, F = { vind: 'wind', fossil: 'thermal', 'förbrukning': 'load' };
    const list = (x) => x.match(/data:\s*\[([^\]]*)\]/)[1].split(',').map((v) => v.replace(/["\s]/g, '')), times = list(s.slice(s.indexOf('xAxis')));
    const clock = (ms) => localDay(ms, 'Europe/Helsinki', true).slice(3).map(p2).join(':');
    let last = Math.floor(Date.now() / Q) * Q;
    for (let k = 0; clock(last) !== times.at(-1); k++, last -= Q) if (k > 8) throw new Error('kraftnat.ax is more than two hours behind');
    for (const part of s.split(/name:\s*(?=')/).slice(1)) {
      const f = F[part.match(/^'([^']*)'/)[1]];
      if (f) list(part).forEach((v, i) => { if (v !== '' && v !== 'null') (out[last - (times.length - 1 - i) * Q] ||= {})[f] = Math.max(0, Number(v)); });
    }
    return out;
  },
  async GE() { // the last three quarters
    const q = Math.floor(Date.now() / 900e3) * 900e3, got = await gse([q, q - 900e3, q - 1800e3]);
    if (!got.length) throw new Error('admin.gse.com.ge has no new file');
    return Object.fromEntries(got);
  },
  async RO() { // one set of readings, refreshed every few seconds
    const o = Object.assign({}, ...(await getJson('https://www.transelectrica.ro/sen-filter')));
    const [, y, m, d, h, mi] = o.row1_HARTASEN_DATA.match(/(\d+)\/(\d+)\/(\d+) (\d+):(\d+)/).map(Number), ms = localMs('Europe/Bucharest', 2000 + y, m, d, h, mi);
    const v = (k) => Math.max(0, Number(o[k]) || 0);
    if (!v('PROD')) return {};
    return { [Math.round(ms / 600e3) * 600e3]: { nuclear: v('NUCL'), coal: v('CARB'), gas: v('GAZE'), hydro: v('APE'), wind: v('EOLIAN'), solar: v('FOTO'), biomass: v('BMASA'), storage: v('ISPOZ'), load: v('CONS') } };
  },
  async LT() { // the current mix, and today's load every 15 minutes
    const { intro, fuel } = (await getJson('https://www.litgrid.eu/wp-content/plugins/litgrid-system-data/api.php?action=dashboard&lang=en')).data, out = {}, tz = 'Europe/Vilnius';
    for (const [t, , load] of intro.chart_rows) {
      const [y, m, d, h, mi] = t.match(/\d+/g).map(Number); // months count from 0
      if (load !== null) out[localMs(tz, y, m + 1, d, h, mi)] = { load };
    }
    const F = { Wind: 'wind', Sun: 'solar', Hydroelectric: 'hydro', 'Storage devices': 'storage', 'PT thermal power': 'thermal', Other: 'other' };
    const ms = localMs(tz, ...fuel.sources[0].time.match(/\d+/g).slice(0, 5).map(Number));
    out[ms] = { ...out[ms], ...Object.fromEntries(fuel.sources.map((s) => [F[s.title] || 'other', Math.max(0, s.value)])) };
    return out;
  },
  async HR() { // one set of readings, refreshed every few seconds
    const { updateTime, resources } = await getJson('https://www.hops.hr/Home/PowerExchange'), [y, m, d, h, mi] = updateTime.match(/\d+/g).map(Number);
    const v = (name) => Math.max(0, resources.find((r) => r.sourceName === name)?.value || 0), all = v('Ukupna proizvodnja');
    const wind = v('Proizvodnja VE'), solar = v('Proizvodnja SE'), storage = v('Proizvodnja BS'), load = v('Opterećenje EES-a');
    if (!all || !load) return {};
    return { [Math.round(localMs('Europe/Zagreb', y, m, d, h, mi) / 600e3) * 600e3]: { rest: Math.max(0, all - wind - solar - storage), wind, solar, storage, load } };
  },
  async BA() { // yesterday's and today's hours
    return Object.fromEntries(await ARCHIVE.BA(Date.now() - DAY, Date.now()));
  },
  /* The five French places outside the mainland's grid: EDF, 5 minutes (Corsica 15), refreshed every hour. Each file holds the last day (Corsica two weeks). */
  ...Object.fromEntries(Object.entries({
    RE: ['corse', 'prod-electricite-temps-reel-974', { diesel: 'biomass', charbon: 'biomass', turbines_combustion: 'oil' }], // plants converted from coal and heavy oil to wood pellets and liquid biofuel; the columns kept their names
    GP: ['guadeloupe', 'mix-temps-reel-guadeloupe', {}],
    GF: ['corse', 'production-d-electricite-par-filiere-en-temps-reel-guyane', {}],
    MQ: ['corse', 'production-delectricite-par-filiere-en-temps-reel-martinique', {}],
    COR: ['corse', 'production-delectricite-par-filiere-en-temps-reel', {}],
  }).map(([id, [host, name, own]]) => [id, async () => {
    if (new Date().getUTCMinutes() % 30 >= 10) return {};
    const F = { ...EDF, ...own }, step = (id === 'COR' ? 15 : 5) * 60e3, out = {}, night = [], all = [];
    const { results } = await getJson(`https://opendata-${host}.edf.fr/data-fair/api/v1/datasets/${name}/lines?size=300&sort=-date`);
    for (const r of results) {
      const ms = Math.round(Date.parse(r.date) / step) * step, o = {};
      if (!(r.total > 0) || Date.now() - ms > 4 * DAY) continue; // an old row can be left behind in the file
      for (const [k, f] of Object.entries(F)) if (typeof r[k] === 'number') o[f] = (o[f] || 0) + r[k];
      out[ms] = { ...o, load: r.total };
      (Number(r.date.slice(11, 13)) < 4 ? night : all).push(r.photovoltaique || 0);
    }
    // Solar that goes on through the night is a stuck meter, and then the total is wrong too.
    if (night.length > 12 && night.reduce((a, b) => a + b) / night.length > 0.25 * Math.max(...all)) throw new Error('solar output is stuck');
    return out;
  }])),
  PR: pr,
  JP: japan,
  PH: philippines,
  MX: mexico, // { zones: { id: … } }, all nine at once
};
export async function collectEU(env, off = []) {
  if (new Date().getUTCMinutes() % 10 >= 5) return; // every other run
  const days = {};
  await Promise.all(Object.entries(COLLECT).filter(([id]) => !off.includes(id)).map(async ([id, read]) => {
    try {
      const all = await read(), got = Object.entries(all.zones || { [id]: all }).flatMap(([zone, times]) => Object.entries(times).map(([ms, o]) => [ms, o, zone]));
      if (got.some(([ms]) => ms > Date.now() + HOUR)) throw new Error('sent a time in the future'); // a misread date must not end up under another day
      for (const [ms, o, zone] of got) (((days[iso(Number(ms)).slice(0, 10)] ||= {})[zone] ||= {})[ms] = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 10) / 10])));
    } catch (e) { console.error('collectEU', id, e.message); } // one operator being down must not stop the others
  }));
  for (const [day, got] of Object.entries(days)) {
    const old = (await env.GT.get(`eu:${day}`, 'json')) || {}, before = JSON.stringify(old);
    for (const [id, times] of Object.entries(got)) for (const [ms, o] of Object.entries(times)) (old[id] ||= {})[ms] = { ...old[id][ms], ...o };
    if (JSON.stringify(old) !== before) await env.GT.put(`eu:${day}`, JSON.stringify(old));
  }
}
const STORED = {
  AX: ['PT15M', 'Kraftnät Åland', 'https://www.kraftnat.ax/', 'Cables to Sweden and Finland are not generation.', 'Consumption.', undefined, '27 December 2026'],
  EC: ['PT30M', 'CENACE', 'https://www.cenace.gob.ec/info-operativa/InformacionOperativa.htm', 'Other is wind, solar, biomass and biogas.', 'National demand.', undefined, '27 December 2026'],
  NI: ['PT1H', 'CNDC (Nicaragua)', 'https://www.cndc.gob.ni/', 'Exchange with neighbours is not generation.', 'Demand.', undefined, '27 December 2026'],
  PA: ['PT10M', 'CND (Panama)', 'https://sitr.cnd.com.pa/m/pub/gen.html', 'Gas, coal and biomass are the sum of the units that burn them; the other thermal units are shown as oil.', 'Demand.', undefined, '27 December 2026'],
  TR: ['PT15M', 'TEİAŞ', 'https://ytbsbilgi.teias.gov.tr/ytbsbilgi/frm_istatistikler.jsf', 'Other is waste heat.', 'Load of the Turkish system.', undefined, '27 December 2026'],
  GE: ['PT15M', 'Georgian State Electrosystem', 'https://gse.com.ge/en/for-customer-60/data-from-the-power-system-61/power-balance-64', 'Average of three minutes, every quarter of an hour. Thermal plants, which burn gas, are shown as gas.', 'Consumption.'],
  RO: ['PT10M', 'Transelectrica', 'https://www.transelectrica.ro/en/web/tel/home', 'Coal is mostly lignite.', 'Consumption.'],
  LT: ['PT15M', 'Litgrid', 'https://www.litgrid.eu/sistemos-duomenys', 'Plants on and below the transmission grid.', 'National consumption.', 'CC BY 4.0'],
  ...Object.fromEntries(Object.entries({ RE: 'reunion', GP: 'guadeloupe', GF: 'guyane', MQ: 'martinique', COR: 'corse' }).map(([id, h]) => [id, [id === 'COR' ? 'PT15M' : 'PT5M', 'EDF', `https://opendata-${h}.edf.fr`,
    `Estimated by EDF from its meters, hourly.${id === 'RE' ? ' Biomass is wood pellets, bagasse and liquid biofuel.' : ''}${id === 'COR' ? ' Imports by cable are not generation.' : ''}`,
    `Everything fed into the grid${id === 'COR' ? ', imports included' : ''}.`, 'Licence Ouverte 2.0', '27 December 2026']])),
  HR: ['PT10M', 'HOPS', 'https://www.hops.hr/', 'HOPS names wind, solar and batteries; hydro and thermal plants are one figure.', 'Load of the Croatian system, partly estimated.', undefined, '27 December 2026'],
  PR: ['PT10M', 'PREPA', 'https://operationdata.prepa.pr.gov/', 'Gas and oil are split by the shares on PREPA\'s page, which are whole percentages. Biomass is landfill gas.', '', undefined, '28 December 2026'],
  ...Object.fromEntries(Object.keys(MX).map((id) => [`MX-${id}`, ['PT1H', 'CENACE (Mexico)', 'https://www.cenace.gob.mx/GraficaDemanda.aspx', 'Net generation, which CENACE does not split by source here.', 'Demand.', undefined, '28 December 2026']])),
  JP: ['PT1H', 'OCCTO', 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/LOGIN_login', 'Generation comes out a month later, in the daily figures.', 'Demand in the ten areas together.', 'Free use with the source named', '28 December 2026'],
  PH: ['PT5M', 'IEMOP', 'https://www.iemop.ph/', 'Load only.', 'Demand in Luzon, Visayas and Mindanao together.', undefined, '28 December 2026'],
  BA: ['PT1H', 'NOSBiH', 'https://www.nosbih.ba/en/ees/graf-potrosnje/', 'NOSBiH does not split production by source.', 'Consumption.'],
};
// Days from before our own collection began, from the operator's archive: [ms, { fuel: MW, load: MW }] each.
const ARCHIVE = {
  GE: (since, until) => { // one file for each hour, or fewer over more than a day and a half
    const step = Math.ceil((until - since) / (36 * HOUR)) * HOUR, times = [];
    for (let t = Math.ceil(since / HOUR) * HOUR; t < until; t += step) times.push(t);
    return gse(times);
  },
  async RO(since, until) { // Transelectrica's chart as a spreadsheet, a reading about every ten minutes, newest first, on Romania's clock
    const P = '_SENGrafic_WAR_SENGraficportlet_', tz = 'Europe/Bucharest';
    const q = new URLSearchParams({ p_p_id: 'SENGrafic_WAR_SENGraficportlet', p_p_lifecycle: 2, p_p_state: 'maximized', p_p_mode: 'view', p_p_cacheability: 'cacheLevelPage', [`${P}random`]: 'random', [`${P}excel`]: 'true' });
    for (const [side, [y, m, d]] of [['start', localDay(since, tz)], ['end', localDay(until + DAY, tz)]]) for (const [k, v] of Object.entries({ day: d, month: m, year: y, Hour: 0, Minute: 0 })) q.set(`${P}${side}_${k}`, v);
    const [head, ...body] = await sheet(await getRaw(`https://www.transelectrica.ro/widget/web/tel/sen-grafic?${q}`));
    const F = { Consum: 'load', Carbune: 'coal', Hidrocarburi: 'gas', Ape: 'hydro', Nuclear: 'nuclear', Eolian: 'wind', Foto: 'solar', Biomasa: 'biomass' }, col = head.map((h) => F[h?.split('[')[0]]);
    const out = new Map();
    let before = Infinity;
    for (const r of body) {
      const t = r[0]?.match(/(\d+)-(\d+)-(\d+) (\d+):(\d+)/)?.slice(1).map(Number);
      if (!t) continue;
      let ms = localMs(tz, t[2], t[1], t[0], t[3], t[4]);
      if (ms > before) ms -= HOUR; // the hour the clock shows twice in autumn
      before = ms;
      out.set(Math.round(ms / 600e3) * 600e3, Object.fromEntries(col.flatMap((f, i) => (f && r[i] ? [[f, Math.max(0, parseFloat(r[i]))]] : [])))); // a star after a figure marks the operator's own estimate
    }
    return [...out];
  },
  async BA(since, until) {
    return (await Promise.all(daysOf(since, until, 'Europe/Sarajevo').map(async ([y, m, d]) => {
      const r = await fetchOk('https://www.nosbih.ba/en/wp-admin/admin-ajax.php', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'production', production: `date=${p2(d)}.${p2(m)}.${y}.` }).toString() });
      const read = r.body.getReader(), dec = new TextDecoder();
      let s = '';
      while (!s.trimEnd().endsWith('}')) { const { done, value } = await read.read(); if (done) break; s += dec.decode(value, { stream: true }); } // the server leaves the connection open after its answer
      read.cancel().catch(() => {});
      return bosnia(JSON.parse(s).data, [y, m, d]);
    }))).flat();
  },
};
// Each hour is named by its end on Bosnia's clock.
const bosnia = (s, [y, m, d]) => [...s.matchAll(/production-time">(\d+):00<.*?production-actual">([\d.]*)<.*?consumption-actual">([\d.]*)</gs)].filter((r) => Number(r[2]))
  .map((r) => [localMs('Europe/Sarajevo', y, m, d, Number(r[1]) || 24) - HOUR, { total: Number(r[2]), ...(Number(r[3]) && { load: Number(r[3]) }) }]);
const read = new WeakMap(); // the zones of one visitor's request (span is that request's own object) share its days
export async function stored(span, env, id) {
  const { since, until } = span;
  if (!env?.GT) throw Object.assign(new Error('European data store not set up yet'), { status: 503 });
  const keys = read.get(span) || [];
  if (!read.has(span)) read.set(span, keys);
  if (!keys.length) for (let d = Math.floor(since / DAY) * DAY; d < Math.min(until, Date.now() + HOUR); d += DAY) keys.push(env.GT.get(`eu:${iso(d).slice(0, 10)}`, 'json'));
  const rows = [], lrows = [], [resolution, name, url, note, use, licence, begun = '26 December 2026'] = STORED[id];
  const own = (await Promise.all(keys)).flatMap((day) => Object.entries(day?.[id] || {})).map(([k, o]) => [Number(k), o]), begin = Math.min(until, ...own.map(([ms]) => ms));
  const older = ARCHIVE[id] && begin - since > HOUR ? (await ARCHIVE[id](since, begin)).filter(([ms]) => ms < begin) : [];
  for (const [ms, { load, ...o }] of [...older, ...own]) {
    if (ms < since || ms >= until) continue;
    for (const [f, v] of Object.entries(o)) rows.push([ms, f, v]);
    if (load) lrows.push([ms, load]);
  }
  const out = build(rows, {
    resolution, source: { name, url, licence: licence || NONE, credit: name },
    note: ARCHIVE[id] ? note : `Collected by GridTrackr since ${begun}. ${note}`, load: lrows.length ? { rows: lrows, resolution, note: use } : null,
  });
  return out.t.length || !out.load ? out : { ...out, t: out.load.t }; // some places have load only
}

/* ---------------- Latvia: AST, hourly, since 2015 ---------------- */
const AST = { Hidro: 'hydro', Siltums: 'thermal', 'Vējš': 'wind', 'Mazās stacijas': 'other' };
export async function lv({ since, until }) {
  const days = daysOf(since, until, 'Europe/Riga').map(([y, m, d]) => `${y}-${p2(m)}-${p2(d)}`), a = days[0], b = days.at(-1), base = 'https://www.ast.lv/en/ajax/charts';
  const [gen, use] = await Promise.all([getJson(`${base}/generations-daily?generationsDate=${a}&generationsDateTo=${b}`), getJson(`${base}/consumptions-daily?consumptionsDate=${a}&consumptionsDateTo=${b}`)]);
  const points = (s) => (s?.data || []).filter((p) => p.y !== null && p.x >= since && p.x < until && p.x < Date.now());
  return build(gen.filter((s) => AST[s.id]).flatMap((s) => points(s).map((p) => [p.x, AST[s.id], Math.max(0, p.y)])), {
    resolution: 'PT1H', source: { name: 'AST', url: 'https://www.ast.lv/en', licence: NONE, credit: 'Augstsprieguma tīkls (AST)' },
    note: 'Other is small plants, solar included.', load: { rows: points(use.find((s) => s.id === 'Patēriņš')).map((p) => [p.x, p.y]), resolution: 'PT1H', note: 'Consumption.' },
  });
}

/* ---------------- Uruguay: ADME, 10 min, about two hours behind ---------------- */
// The page prepares a spreadsheet for the days asked for (Uruguay's calendar, UTC-3 all year; the last day is not included). Data starts in 2019.
const ADME = ['hydro', 'hydro', 'hydro', 'hydro', 'wind', 'solar', 'thermal', 'biomass', null, null, null, 'load']; // four hydro plants; three imports
export async function uy({ since, until }) {
  const day = (ms) => iso(ms - 3 * HOUR).slice(0, 10).split('-').reverse().join('/');
  const q = `fecha_ini=${day(since)}&fecha_fin=${day(Math.min(until, Date.now()) + DAY)}&send=MOSTRAR`;
  const file = (await getRaw(`https://pronos.adme.com.uy/gpf.php?${q}`, 'text')).match(/\/cache\/\w+_diezminutal\.ods/)?.[0];
  if (!file) throw new Error('ADME has no figures for these days');
  const all = await inZip(await getRaw(`https://pronos.adme.com.uy${file}`), 'content.xml'), first = all.indexOf('<table:table '), rows = [], lrows = [];
  const text = all.slice(first, all.indexOf('</table:table>', first)); // the first sheet is the summary
  if (!/Palmar<.*?E[^<]*lica<.*?Solar<.*?rmica<.*?Biomasa<.*?Demanda</s.test(text.slice(0, 6000))) throw new Error('ADME changed the columns of its spreadsheet');
  for (const [r] of text.matchAll(/<table:table-row.*?<\/table:table-row>/gs)) {
    const t = r.match(/date-value="([^"]+)"/)?.[1], v = [...r.matchAll(/office:value="([^"]*)"/g)].map((m) => Number(m[1])), ms = Date.parse(`${t}-03:00`);
    if (!t || v.length !== ADME.length || ms < since || ms >= until) continue;
    v.forEach((x, i) => { if (ADME[i] === 'load') { if (x > 0) lrows.push([ms, x]); } else if (ADME[i]) rows.push([ms, ADME[i], Math.max(0, x)]); });
  }
  return build(rows, {
    resolution: 'PT10M',
    source: { name: 'ADME', url: 'https://pronos.adme.com.uy/gpf.php', licence: 'Open data (Uruguay, Decree 54/2017)', credit: 'Administracion del Mercado Electrico (ADME)' },
    note: 'Approximate values from the control system. Hydro is the Uruguayan share of Salto Grande and the three plants on the Rio Negro.', load: { rows: lrows, resolution: 'PT10M', note: 'Demand.' },
  });
}

/* ---------------- Cyprus: TSOC, 15 min, for the area under the government's control ---------------- */
// One page holds 1, 3, 7 or 15 days as chart rows: [time, forecast, wind, small plants, demand, conventional].
export async function cy({ since, until }) {
  const tz = 'Asia/Nicosia', days = daysOf(since, until, tz), rows = [], lrows = [], night = {}, got = [], [y, m, d] = days[0], n = [1, 3, 7, 15].find((k) => k >= days.length);
  const page = await getRaw(`https://tsoc.org.cy/electrical-system/archive-total-daily-system-generation-on-the-transmission-system/?startdt=${p2(d)}-${p2(m)}-${y}&enddt=%2B${n}days`, 'text');
  for (const part of page.split('var dateStr = "').slice(1)) {
    const t = part.slice(0, 120).match(/\d+/g).map(Number), v = part.match(/\[dateStrFormat, ([^,\]]+), ([^,\]]+), ([^,\]]+), ([^,\]]+), ([^,\]]+)\]/)?.slice(1).map((x) => (x.trim() === 'null' ? null : Number(x)));
    const ms = localMs(tz, ...t.slice(0, 5));
    if (!v || v[4] === null || !(v[4] > 0)) continue;
    const date = t.slice(0, 3).join('-');
    if (t[3] < 4) night[date] = Math.min(night[date] ?? Infinity, v[2]);
    if (ms >= since && ms < until) got.push([ms, date, v]);
  }
  // The small plants are solar panels plus a few that also run at night: their level after midnight counts as other, the rest as solar.
  for (const [ms, date, [, wind, small, sum, thermal]] of got) {
    const other = Math.min(small, night[date] ?? 0);
    rows.push([ms, 'wind', wind], [ms, 'solar', small - other], [ms, 'other', other], [ms, 'thermal', thermal]);
    lrows.push([ms, sum || wind + small + thermal]); // older days leave the sum out; Cyprus has no cable to other countries
  }
  return build(rows, {
    resolution: 'PT15M', source: { name: 'TSOC', url: 'https://tsoc.org.cy/', licence: NONE, credit: 'Transmission System Operator Cyprus (TSOC)' },
    note: 'Solar and other are the small plants on the distribution grid, estimated by TSOC as one figure; other is their level at night. Thermal is the conventional power stations.', load: { rows: lrows, resolution: 'PT15M', note: 'Total demand.' },
  });
}

/* ---------------- Peru: COES, 30 min, about 20 minutes behind ---------------- */
// Fuels come a day at a time, demand for the whole period. Each half hour is named by its end on Peru's clock (UTC-5 all year).
const COES = { 'BIOGÁS': 'biomass', 'CARBÓN': 'coal', DIESEL: 'oil', RESIDUAL: 'oil', 'EÓLICA': 'wind', GAS: 'gas', 'NAFTA & GAS REFINERÍA': 'gas', 'HÍDRICO': 'hydro' };
export async function pe({ since, until }) {
  const ask = async (what, a, b) => (await fetchOk(`https://www.coes.org.pe/Portal/portalinformacion/${what}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ fechaInicial: a, fechaFinal: b, indicador: 0 }).toString() })).json();
  const at = (p) => { const [y, m, d, h, mi] = p.Nombre.match(/\d+/g).map(Number); return Date.UTC(y, m - 1, d, h + 5, mi) - HOUR / 2; }, inside = (ms) => ms >= since && ms < until && ms < Date.now();
  const day = ([y, m, d]) => `${p2(d)}/${p2(m)}/${y}`, days = daysOf(since, until, 'America/Lima').map(day), rows = [], lrows = [];
  const [demand] = await Promise.all([ask('Demanda', days[0], days.at(-1)), ...days.map(async (d) => {
    const all = (await ask('Generacion', d, d)).GraficoTipoCombustible.Series || [], night = (s) => s.Data.reduce((a, p) => a + (new Date(at(p)).getUTCHours() < 9 ? p.Valor || 0 : 0), 0); // midnight to four in Peru
    // COES has the names of solar and bagasse the wrong way round: "BAGAZO" follows the sun and "SOLAR" runs all night.
    const pair = all.filter((s) => s.Name === 'SOLAR' || s.Name === 'BAGAZO').sort((a, b) => night(a) - night(b) || (a.Name === 'BAGAZO' ? -1 : 1));
    for (const s of all) { const f = s === pair[0] && pair.length === 2 ? 'solar' : pair.includes(s) ? 'biomass' : COES[s.Name.trim()] || 'other'; for (const p of s.Data) if (inside(at(p))) rows.push([at(p), f, p.Valor || 0]); }
  })]);
  for (const p of demand.Chart.Series.find((s) => s.Name === 'Ejecutado')?.Data || []) if (p.Valor > 0 && inside(at(p))) lrows.push([at(p), p.Valor]);
  return build(rows, {
    resolution: 'PT30M', source: { name: 'COES', url: 'https://www.coes.org.pe/Portal/portalinformacion/generacion', licence: NONE, credit: 'COES (Peru)' },
    note: 'Generation on the national interconnected system.', load: { rows: lrows, resolution: 'PT30M', note: 'Demand.' },
  });
}

/* ---------------- Faroe Islands: SEV, hourly, about three hours behind, since 2022 ---------------- */
const SEV = { Oil: 'oil', Water: 'hydro', Wind: 'wind', Biogas: 'biomass', Solar: 'solar' };
export async function fo({ since, until }) {
  const at = (ms) => iso(ms).replace(/\D/g, '').slice(0, 14), sums = new Map();
  const list = (await getJson(`https://www.sev.fo/api/elproduction/search?type=item&group=motivepower&from=${at(since)}&to=${at(until)}`)).map((r) => [Date.parse(`${r.date.replace(' ', 'T')}Z`), SEV[r.motivepower] || 'other', r.mwh]);
  for (const [ms, , v] of list) sums.set(ms, (sums.get(ms) || 0) + v);
  return build(list.filter(([ms]) => sums.get(ms) > 0 && ms >= since && ms < until), {
    resolution: 'PT1H', source: { name: 'SEV', url: 'https://www.sev.fo/', licence: NONE, credit: 'SEV' }, note: 'All plants on the islands.',
  });
}
