// ENTSO-E Transparency Platform: generation by type (16.1.B&C) and total load (6.1.A), as the grid operators report them.
// The key is the Worker secret ENTSO-E_API. It travels in the address, so an address must never end up in an error or a log.
import { HOUR, iso, fetchOk } from './common.js';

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

// A look at what ENTSO-E has for the last two days and how late it comes, kept in KV under check:entsoe. Nothing on the site or in the API uses it.
const LOOK = { ...AREA, TenneT: '10YDE-EON------1', GR: '10YGR-HTSO-----Y', BE: '10YBE----------2', XK: '10Y1001C--00100H' };
export async function checkEntsoe(env) {
  if (!env?.['ENTSO-E_API'] || new Date().getUTCMinutes() % 10 < 5) return; // the runs in which the other collectors rest
  const now = Date.now(), span = { since: now - 48 * HOUR, until: now }, old = (await env.GT.get('check:entsoe', 'json')) || {}, areas = {}, newest = {};
  for (const [name, area] of Object.entries(LOOK)) { // one area at a time, gently
    const got = await Promise.all([generation, load].map((f) => f(span, env, area).catch((e) => e.message)));
    areas[name] = got.map((rows) => (typeof rows === 'string' ? rows : rows.reduce((o, [ms, type, mw]) => { (o[type] ||= {})[ms] = mw; return o; }, {})));
    newest[name] = areas[name].map((o) => (typeof o === 'string' ? o : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, iso(Math.max(...Object.keys(v).map(Number)))]))));
  }
  await env.GT.put('check:entsoe', JSON.stringify({ at: iso(now), areas, seen: [...(old.seen || []), { at: iso(now), newest }].slice(-150) }), { expirationTtl: 7 * 86400 });
}
