// Generation by fuel type and load per zone (bidding zone in Europe, balancing authority in the US),
// at each source's finest resolution, normalised to one shape:
// { zone, country, unit: 'MW', resolution, t: [ISO UTC], series: { fuel: [MW|null] }, load, source, note }
// Zones are kept apart. A country total is offered on top, as the sum of that country's own zones
// (getCountry); zones of different countries are never added together.
// Pure fetch-based code so it runs in the Worker and, for testing, in a browser.

import { REGIONS as AU_REGIONS, collect as auCollect, regionRows as auRows } from './aemo.js';
import { FUELS, HOUR, iso, getJson, getRaw, fetchOk, build, localDay, localMs } from './common.js';
import { liveOf, perHour, LIVE_FOR } from './live.js';
import { withNewest, loadForecast, italianZone } from './entsoe.js';
import { nordic, statnett, sweden, SETTLED, ee, lv, pl, cz, hu, si, bg, it, IT_ZONES, rs, me, pt, es, sk, uy, cy, pe, stored, fo } from './europe.js';
import { india, mn, lk, kr, th } from './asia.js';
import { cr, bo, gt, bb, ca, dominican, MX } from './america.js';
import { ng } from './africa.js';
import { collect as waCollect } from './wa.js';
import { OFF } from '../public/js/off.js';
export { collectEU, collectIT } from './europe.js';
export { collectLK } from './asia.js';
export { collectLive } from './live.js';

/* ---------------- Germany, Luxembourg and Austria: SMARD (Bundesnetzagentur), 15 min ---------------- */
const SMARD = { 1223: 'lignite', 1224: 'nuclear', 1225: 'wind_offshore', 1226: 'hydro', 1227: 'other', 1228: 'other',
  4066: 'biomass', 4067: 'wind_onshore', 4068: 'solar', 4069: 'coal', 4070: 'pumped_storage', 4071: 'gas' };
async function de({ since, until }, env, R) {
  const base = 'https://www.smard.de/app/chart_data';
  const idx = await getJson(`${base}/4071/${R}/index_quarterhour.json`);
  const recent = R === 'DE' && until > Date.now() - 72 * HOUR, early = recent ? since - 48 * HOUR : since; // the days before are what TenneT's part is taken from
  const ts = idx.timestamps.filter((x) => x >= early - 7 * 24 * HOUR - HOUR && x < until); // one file per week
  let rows = [], lrows = [];
  const all = { ...SMARD, 410: 'LOAD' };
  if (R === 'AT') for (const id of [1223, 1224, 1225]) delete all[id]; // no lignite, nuclear or wind at sea
  await Promise.all(Object.entries(all).flatMap(([id, fuel]) => ts.map(async (stamp) => {
    let d;
    try { d = await getJson(`${base}/${id}/${R}/${id}_${R}_quarterhour_${stamp}.json`); } catch { return; } // e.g. nuclear, which ended in April 2023
    for (const [ms, v] of d.series) if (ms >= early && ms < until && v !== null) (fuel === 'LOAD' ? lrows.push([ms, v * 4]) : rows.push([ms, fuel, v * 4])); // MWh per 15 min -> MW
  })));
  const alone = ['LU', 'AT'].includes(R), late = recent ? await tennetLate(base, ts, rows, lrows, { since, until }).catch((e) => { console.error('Germany without TenneT', e.message); return null; }) : null;
  if (recent) [rows, lrows] = [rows, lrows].map((x) => x.filter((r) => r[0] >= since));
  const guess = alone ? null : await byArea(base, ts, rows, R), est = [...(guess?.est || []), ...(late ? late.methods.flatMap((m) => m.fuels) : [])];
  // Without its wind or solar the total would be far too low, so the newest readings wait until all three are there.
  const full = alone || until < Date.now() - 72 * HOUR ? Infinity : Math.min(...Object.keys(AREAS).map((f) => rows.reduce((m, r) => (r[1] === f ? Math.max(m, r[0]) : m), 0)));
  return build(rows.filter((r) => r[0] <= full), {
    resolution: 'PT15M', ...guess, ...(est.length && { est, est_method: [...(guess?.est_method || []), ...(late?.methods || [])] }),
    source: { name: 'SMARD (Bundesnetzagentur)', url: 'https://www.smard.de', licence: 'CC BY 4.0', credit: 'Bundesnetzagentur | SMARD.de' },
    note: `${ZONES[R].name}. Net generation fed into the grid, converted from MWh per quarter hour to MW.${guess?.est ? " Where Amprion has not published its measured solar, Amprion's own forecast of that morning stands in for its area." : ''}${late ? ' TenneT sends its plants and its load to SMARD about once a day: until then its part is an estimate, see est_method.' : ''}`,
    load: { rows: lrows, resolution: 'PT15M', note: 'Total grid load (Netzlast).', ...(late?.load && { est: true, est_method: late.load }) },
  });
}

// SMARD leaves a source out of Germany's total as soon as one of the four grid areas has not sent its own. Then the areas are added up here, from measured figures only:
// TenneT publishes its wind and solar on its own site too, often hours before they reach SMARD. The one exception is solar at Amprion, which measures it a day or two later: until then
// its forecast stands in, marked as an estimate. Hours that stay incomplete are left out by the page.
const AREAS = { wind_onshore: [4067, ['50Hertz', 'Amprion', 'TenneT', 'TransnetBW']], wind_offshore: [1225, ['50Hertz', 'TenneT']], solar: [4068, ['50Hertz', 'Amprion', 'TenneT', 'TransnetBW']] };
async function byArea(base, ts, rows, R) {
  const guess = new Set(), also = new Set(), ahead = new Map(), site = {}, times = [...new Set(rows.filter((r) => r[1] === 'biomass').map((r) => r[0]))];
  await Promise.all(Object.entries(AREAS).map(async ([fuel, [id, areas]]) => {
    const have = new Set(rows.filter((r) => r[1] === fuel).map((r) => r[0])), gap = times.filter((ms) => !have.has(ms));
    if (gap.length < 8) return; // the newest quarters often come in one by one
    const first = Math.min(...gap), last = Math.max(...gap), weeks = ts.filter((t) => t > first - 7 * 24 * HOUR - 2 * HOUR && t <= last), kind = fuel === 'solar' ? 'solar' : 'wind';
    // a week without any reading yet has no file
    const read = async (a) => new Map((await Promise.all(weeks.map((t) => getJson(`${base}/${id}/${a}/${id}_${a}_quarterhour_${t}.json`).catch((e) => { if (/404/.test(e.message)) return { series: [] }; throw e; })))).flatMap((d) => d.series).filter((x) => x[1] !== null).map(([ms, v]) => [ms, v * 4]));
    try {
      const plan = new Map(), parts = await Promise.all([...areas, ...(R === 'DE-LU' && fuel !== 'wind_offshore' ? ['LU'] : [])].map(async (a) => {
        const own = await read(a), lacks = gap.filter((ms) => !own.has(ms));
        if (a === 'TenneT' && lacks.length) for (const [ms, o] of await (site[kind] ||= tennet(kind, first, last)).catch((e) => { console.error('TenneT', e.message); return []; })) if (!own.has(ms) && o[fuel] !== undefined) { own.set(ms, o[fuel]); if (o[fuel]) also.add('TenneT'); }
        if (a === 'Amprion' && fuel === 'solar' && lacks.length) for (const [ms, ahead, real] of await amprionSolar(lacks).catch(() => [])) if (!own.has(ms)) { if (real !== null) own.set(ms, real); else plan.set(ms, ahead); }
        return own;
      }));
      for (const ms of gap) {
        const v = parts.map((own, i) => own.get(ms) ?? (areas[i] === 'Amprion' ? plan.get(ms) : undefined));
        if (v.some((x) => x === undefined || x === null)) continue;
        rows.push([ms, fuel, v.reduce((t, x) => t + x, 0)]);
        if (plan.has(ms)) ahead.set(ms, plan.get(ms));
        if (plan.get(ms) > 0) guess.add(fuel);
      }
    } catch (e) { console.error('Germany by area', fuel, e.message); } // then it stays empty, as before
  }));
  const t = [...ahead.keys()].sort((a, b) => a - b);
  return { ...(guess.size && { est: [...guess], estBy: 'Amprion', est_method: [{ fuels: ['solar'], how: "Measured solar of the 50Hertz, TenneT and TransnetBW areas, plus Amprion's own forecast for its area until its measured solar is published",
    sources: [{ name: 'Amprion', url: 'https://www.amprion.net/' }], forecast: { resolution: 'PT15M', t: t.map(iso), mw: t.map((ms) => Math.round(ahead.get(ms) * 10) / 10) } }] }), ...(also.size && { also: [...also] }) };
}
// TenneT sends everything but its wind and solar once a day, and until then SMARD has no total for Germany. The three other areas are there within the hour, so they are added up here,
// and TenneT's part is taken from the day before, scaled as the three others moved since then. Over 28 days that came within 1 GW of the published total on average, and 0.7 GW for the load.
// Biomass and other hardly change, so there the day before was closer as it was.
const PLANTS = { lignite: [1223], hydro: [1226], other: [1227, 1228], biomass: [4066], coal: [4069], pumped_storage: [4070], gas: [4071], LOAD: [410] }, STEADY = ['biomass', 'other'];
async function tennetLate(base, ts, rows, lrows, { since, until }) {
  const q = 15 * 60e3, day = 24 * HOUR, total = { LOAD: new Map(lrows) };
  for (const f in PLANTS) if (f !== 'LOAD') total[f] = new Map();
  for (const [ms, f, v] of rows) if (PLANTS[f]) total[f].set(ms, (total[f].get(ms) || 0) + v);
  const last = Object.fromEntries(Object.keys(PLANTS).map((f) => [f, [...total[f].keys()].reduce((a, b) => Math.max(a, b), 0)])), first = Math.min(...Object.values(last)) + q;
  if (!(first > 0) || Date.now() - first < 3 * HOUR) return null; // the total itself is recent enough
  const weeks = ts.filter((t) => t > first - 8 * day - HOUR), others = ['50Hertz', 'Amprion', 'TransnetBW'];
  const read = async (id, a) => new Map((await Promise.all(weeks.map((t) => getJson(`${base}/${id}/${a}/${id}_${a}_quarterhour_${t}.json`).catch((e) => { if (/404/.test(e.message)) return { series: [] }; throw e; })))).flatMap((d) => d.series).filter((x) => x[1] !== null).map(([ms, v]) => [ms, v * 4]));
  const got = Object.fromEntries(await Promise.all(Object.entries(PLANTS).map(async ([f, ids]) => [f, (await Promise.all(ids.flatMap((id) => others.map((a) => read(id, a))))).filter((m) => m.size)])));
  const end = Math.min(...Object.values(got).flat().map((m) => Math.max(...m.keys()))), methods = [];
  const sum = (f, ms) => { let s = 0; for (const m of got[f]) { if (!m.has(ms)) return null; s += m.get(ms); } return s; };
  let load = null;
  for (const f in PLANTS) {
    const t = [], mw = [], before = [];
    for (let ms = Math.max(since, last[f] + q); ms <= end && ms < until; ms += q) {
      const now = sum(f, ms);
      const d = [1, 2].map((n) => ms - n * day).find((x) => total[f].has(x) && x <= last[f] && sum(f, x) !== null); // the day before, or the one before that
      if (now === null || d === undefined) continue;
      const then = sum(f, d), theirs = Math.max(0, total[f].get(d) - then), moved = STEADY.includes(f) || then < 1 ? 1 : Math.min(3, Math.max(1 / 3, now / then)), part = theirs * moved;
      if (f === 'LOAD') lrows.push([ms, now + part]); else rows.push([ms, f, now + part]);
      t.push(iso(ms)); mw.push(Math.round(part * 10) / 10); before.push(Math.round(theirs * 10) / 10);
    }
    if (!mw.some((v) => v >= 0.5)) continue; // TenneT has no lignite plants: that is measured in full
    const how = { sources: [{ name: 'Bundesnetzagentur | SMARD.de', url: 'https://www.smard.de' }], forecast: { resolution: 'PT15M', t, mw, before },
      how: `Measured in the areas of 50Hertz, Amprion and TransnetBW. TenneT reports about once a day: until then its part is what it was at the same time the day before${STEADY.includes(f) ? '' : ', scaled by how the three other areas moved since then'}` };
    if (f === 'LOAD') load = how; else methods.push({ fuels: [f], ...how });
  }
  return methods.length || load ? { methods, load } : null;
}
// Amprion's own solar figures: [ms, forecast, measured or null].
async function amprionSolar(gap) {
  const days = new Set(gap.flatMap((ms) => [iso(ms + HOUR).slice(0, 10), iso(ms + 2 * HOUR).slice(0, 10)])), out = [];
  await Promise.all([...days].map(async (d) => {
    for (const { date, values: [ahead, real] } of (await getJson(`https://www.amprion.net/api/grid-data/items/PV_EINSPEISUNG/quarterhour/${d}`)).items) {
      const [D, M, Y, h, mi] = date.match(/\d+/g).map(Number);
      out.push([localMs('Europe/Berlin', Y, M, D, h, mi), ahead, real ?? null]);
    }
  }));
  return out;
}
// TenneT's own measured wind (all of it, and the part at sea) or solar: the file behind the download button on its page. Map of ms to { fuel: MW }.
async function tennet(kind, from, to) {
  const host = 'https://netztransparenz.tennet.eu', plain = (x) => x.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const page = await getRaw(`${host}/electricity-market/transparency-pages/transparency-germany/network-figures/actual-and-forecast-${kind}-energy-feed-in/`, 'text');
  const form = page.match(/<form method="post" id="csvForm"[^]*?<\/form>/)?.[0];
  if (!form) throw new Error(`no download on the ${kind} page`);
  const q = new URLSearchParams([...form.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [plain(m[1]), plain(m[2])])), day = (ms) => iso(ms + HOUR).slice(0, 10);
  q.set('tx_tennetcw_transparency[sDate]', day(from)); q.set('tx_tennetcw_transparency[eDate]', day(to + 25 * HOUR)); // the last day itself is left out
  const csv = await (await fetchOk(host + plain(form.match(/action="([^"]+)"/)[1]), { method: 'POST', body: q.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).text();
  const out = new Map(), mw = (x) => (x ? Number(x.replace(',', '.')) : undefined);
  for (const l of csv.trim().split(/\r?\n/).slice(1)) {
    const [d, t, , , all, sea] = l.split(';'), v = mw(all), s = mw(sea);
    if (v === undefined || Number.isNaN(v)) continue;
    const ms = localMs('Europe/Berlin', ...d.split('-').map(Number), ...t.split(':').slice(0, 2).map(Number));
    if (kind === 'solar') out.set(ms, { solar: v }); else if (s !== undefined) out.set(ms, { wind_onshore: v - s, wind_offshore: s });
  }
  return out;
}

/* ---------------- France: éCO2mix (RTE) via ODRÉ, 15 min ---------------- */
async function fr({ since, until }) {
  const base = 'https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets';
  const split = ',eolien_terrestre,eolien_offshore,destockage_batterie'; // only in the real-time dataset
  const ask = (dataset, extra) => {
    const q = new URLSearchParams({
      select: `date_heure,consommation,nucleaire,gaz,charbon,fioul,eolien,solaire,hydraulique,hydraulique_step_turbinage,bioenergies${extra}`,
      where: `date_heure >= date'${iso(since)}' and date_heure < date'${iso(until)}' and nucleaire is not null`,
      order_by: 'date_heure',
    });
    return getJson(`${base}/${dataset}/exports/json?${q}`);
  };
  let d = await ask('eco2mix-national-tr', split);
  // Real-time data covers about the last two months; before that the consolidated figures take over.
  const first = d.length ? Date.parse(d[0].date_heure) : until;
  if (first > since + HOUR && until < Date.now()) d = [...(await ask('eco2mix-national-cons-def', '')).filter((r) => Date.parse(r.date_heure) < first), ...d];
  const rows = [], lrows = [];
  for (const r of d) {
    const ms = Date.parse(r.date_heure);
    lrows.push([ms, r.consommation]);
    const step = Number(r.hydraulique_step_turbinage) || 0;
    rows.push([ms, 'nuclear', r.nucleaire], [ms, 'gas', r.gaz], [ms, 'coal', r.charbon], [ms, 'oil', r.fioul],
      [ms, 'solar', r.solaire], [ms, 'biomass', r.bioenergies], [ms, 'storage', r.destockage_batterie],
      [ms, 'hydro', r.hydraulique === null ? null : r.hydraulique - step], [ms, 'pumped_storage', step]);
    if (r.eolien_terrestre !== null && r.eolien_terrestre !== undefined) rows.push([ms, 'wind_onshore', r.eolien_terrestre], [ms, 'wind_offshore', r.eolien_offshore]);
    else rows.push([ms, 'wind', r.eolien]);
  }
  const half = d.length > 1 && Date.parse(d[1].date_heure) - Date.parse(d[0].date_heure) > 15 * 60e3; // consolidated data can be half-hourly
  return build(rows, {
    resolution: half ? 'PT30M' : 'PT15M',
    source: { name: 'éCO2mix, RTE via ODRÉ', url: 'https://odre.opendatasoft.com/explore/dataset/eco2mix-national-tr/', licence: 'Licence Ouverte 2.0', credit: 'RTE / ODRÉ' },
    note: 'Real-time data, later replaced by consolidated figures.',
    load: { rows: lrows, resolution: half ? 'PT30M' : 'PT15M', note: 'Consumption, mainland France.' },
  });
}

/* ---------------- Great Britain: Elexon BMRS FUELINST, 5 min ---------------- */
const ELEXON = { CCGT: 'gas', OCGT: 'gas', COAL: 'coal', OIL: 'oil', NUCLEAR: 'nuclear', WIND: 'wind', NPSHYD: 'hydro', PS: 'pumped_storage', BIOMASS: 'biomass', OTHER: 'other' };
// Solar panels and small wind farms on local networks: NESO's estimates per half hour, about a tenth of all generation.
// Finished months come from small files (scripts/history.py, every morning), the last days from the store that collectGB keeps up to date.
async function gbLocal(since, until, env) {
  const by = new Map(), read = ({ t0, solar, wind }) => solar.forEach((s, i) => { if (s !== null) by.set(Date.parse(t0) + i * 30 * 60e3, [s, wind[i]]); });
  const months = [];
  for (let d = new Date(since); d <= Math.min(until, Date.now()); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(iso(d.getTime()).slice(0, 7));
  await Promise.all(months.map(async (m) => {
    const path = `/data/gb/${m}.json`, r = await (env?.ASSETS ? env.ASSETS.fetch(`https://gridtrackr.com${path}`) : fetch(path));
    if (r.ok) read(await r.json());
  }));
  const now = until > Date.now() - 48 * HOUR && await env?.GT?.get('gb:local', 'json');
  if (now) read(now);
  return by;
}
export async function collectGB(env, off = []) {
  const at = new Date();
  if (off.includes('GB') || at.getUTCMinutes() % 30 >= 5) return;
  const q = `SELECT "SETTLEMENT_DATE" AS d,"SETTLEMENT_PERIOD" AS p,"EMBEDDED_SOLAR_GENERATION" AS s,"EMBEDDED_WIND_GENERATION" AS w FROM "177f6fa4-ae49-4182-81ea-0c6b35f26ca6" WHERE "SETTLEMENT_DATE">='${iso(at - 48 * HOUR).slice(0, 10)}' AND "SETTLEMENT_DATE"<='${iso(+at + 24 * HOUR).slice(0, 10)}'`;
  const d = await getJson(`https://api.neso.energy/api/3/action/datastore_search_sql?sql=${encodeURIComponent(q)}`);
  const r = d.result.records.map((x) => [localMs('Europe/London', ...x.d.slice(0, 10).split('-').map(Number)) + (x.p - 1) * 30 * 60e3, +x.s, +x.w]).sort((a, b) => a[0] - b[0]);
  if (!r.length) return;
  const n = (r.at(-1)[0] - r[0][0]) / (30 * 60e3) + 1, solar = Array(n).fill(null), wind = Array(n).fill(null);
  for (const [ms, s, w] of r) { const i = (ms - r[0][0]) / (30 * 60e3); solar[i] = s; wind[i] = w; }
  await env.GT.put('gb:local', JSON.stringify({ t0: iso(r[0][0]), solar, wind }));
}
async function gb({ since, until }, env) {
  const long = until - since > 60 * HOUR; // half-hourly averages for longer periods: a tenth of the data
  const q = new URLSearchParams({ publishDateTimeFrom: iso(since), publishDateTimeTo: iso(Math.min(until + 5 * 60e3, Date.now())) });
  const day = (ms) => iso(ms).slice(0, 10), days = `settlementDateFrom=${day(since)}&settlementDateTo=${day(Math.min(until, Date.now()))}`;
  const d = await getJson(`https://data.elexon.co.uk/bmrs/api/v1/datasets/${long ? `FUELHH/stream?${days}` : `FUELINST/stream?${q}`}`);
  const rows = [];
  const local = await gbLocal(since, until, env), half = (ms) => local.get(Math.floor(ms / (30 * 60e3)) * 30 * 60e3), seen = new Set();
  for (const r of d) {
    const f = ELEXON[r.fuelType], ms = Date.parse(r.startTime), e = half(ms);
    if (!f || !e) continue; // a total without the local part would be too low
    rows.push([ms, f, r.generation]);
    if (!seen.has(ms)) { seen.add(ms); rows.push([ms, 'solar', e[0]], [ms, 'wind', e[1]]); }
  }
  const dem = await getJson(`https://data.elexon.co.uk/bmrs/api/v1/demand/outturn/stream?${days}`);
  const lrows = dem.map((r) => [Date.parse(r.startTime), r]).filter(([ms]) => half(ms)).map(([ms, r]) => [ms, r.initialDemandOutturn + half(ms)[0] + half(ms)[1]]);
  return build(rows, {
    resolution: long ? 'PT30M' : 'PT5M',
    source: { name: 'Elexon BMRS (FUELINST) and NESO', url: 'https://bmrs.elexon.co.uk', licence: 'BMRS licence; NESO Open Data Licence', credit: 'Contains BMRS data © Elexon Limited copyright and database right. Supported by National Energy SO Open Data' },
    note: 'Measured on the transmission grid, plus NESO estimates of solar and small wind on local networks.',
    load: { rows: lrows, resolution: 'PT30M', note: 'Initial national demand outturn (INDO), plus the demand met by local solar and wind.' },
  });
}

/* ---------------- Belgium: Elia Open Data ods201, 15 min ---------------- */
const ELIA = { 'Nuclear': 'nuclear', 'Fossil Gas': 'gas', 'Fossil Hard coal': 'coal', 'Fossil Oil': 'oil', 'Wind Onshore': 'wind_onshore',
  'Wind Offshore': 'wind_offshore', 'Solar': 'solar', 'Biomass': 'biomass', 'Hydro Run-of-river and poundage': 'hydro',
  'Hydro Pumped Storage': 'pumped_storage', 'Energy Storage': 'storage', 'Waste': 'other', 'Other': 'other' };
async function be({ since, until }) {
  const span = `datetime >= date'${iso(since)}' and datetime < date'${iso(until)}'`;
  const q = new URLSearchParams({ select: 'datetime,fueltypeentsoe,generatedpower', where: span, order_by: 'datetime' });
  const d = await getJson(`https://opendata.elia.be/api/explore/v2.1/catalog/datasets/ods201/exports/json?${q}`);
  // Elia leaves a value empty while that plant type is not producing: zero, unless nothing has been published for that time yet.
  const filled = new Map();
  for (const r of d) if (r.generatedpower !== null) filled.set(r.datetime, (filled.get(r.datetime) || 0) + 1);
  const rows = d.filter((r) => filled.get(r.datetime) >= 5).map((r) => [Date.parse(r.datetime), ELIA[r.fueltypeentsoe] || 'other', r.generatedpower ?? 0]);
  // Elia's total load: everything used in Belgium. (Its "grid load", ods003, leaves out what is made and used on local networks.) Today's newest hours are in a dataset of their own.
  const total = async (set, col) => (await getJson(`https://opendata.elia.be/api/explore/v2.1/catalog/datasets/${set}/exports/json?${new URLSearchParams({ select: `datetime,${col}`, where: `${span} and ${col} is not null`, order_by: 'datetime' })}`)).map((r) => [Date.parse(r.datetime), r[col]]);
  const today = async () => { // Elia rewrites this one every quarter of an hour, and it is empty for a few seconds then
    for (let k = 0; ; k++) {
      const r = await total('ods002', 'measured');
      if (r.length || k === 2) return r;
      await new Promise((ok) => setTimeout(ok, 4000));
    }
  };
  const lrows = (await Promise.all([until > Date.now() - 24 * HOUR ? today() : [], total('ods001', 'totalload')])).flat();
  return build(rows, {
    resolution: 'PT15M',
    source: { name: 'Elia Open Data (ods201)', url: 'https://opendata.elia.be/explore/dataset/ods201/', licence: 'CC BY 4.0', credit: 'Elia' },
    note: 'Published with a delay of a few hours.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Total load, including local networks and losses.' },
  });
}

/* ---------------- Denmark: Energinet Energi Data Service, 5 min ---------------- */
// One request returns both price areas. The zones of one visitor's request share the download while it runs (span is that request's own object);
// other requests only ever get a finished answer, because Cloudflare cuts off work that belongs to someone else's request.
const running = new WeakMap(), dkDone = { at: 0, key: '', d: null };
// A single past day is fetched as its whole week, so going from day to day does not run into Energinet's limit.
const dkSpan = ({ since, until }) => {
  const W = 7 * 86400e3, from = Math.floor((since + HOUR) / W) * W - HOUR; // weeks start at 23:00 UTC, when Danish winter days do
  return until < Date.now() && until - since <= 25 * HOUR && until <= from + W ? { since: from, until: from + W } : { since, until };
};
// The last two weeks are also kept in our own store, a day per key, because Energinet's limit is often used up by others on Cloudflare's shared addresses.
const DKDAY = 86400e3, dkKey = (ms) => `dk:${iso(ms + HOUR).slice(0, 10)}`, dkStart = (ms) => Math.floor((ms + HOUR) / DKDAY) * DKDAY - HOUR;
async function dkStored(env, { since, until }) { // null unless every day asked for is there
  if (!env?.GT || since < Date.now() - 20 * DKDAY) return null;
  const keys = [];
  for (let d = dkStart(since); d < Math.min(until, Date.now()); d += DKDAY) keys.push(dkKey(d));
  const days = await Promise.all(keys.map((k) => env.GT.get(k, 'json')));
  return days.length && days.every(Boolean) ? { records: days.flat(), own: true } : null;
}
export async function collectDK(env, off = []) { // when the newest figure is half an hour old; first time the last two weeks
  if (off.includes('DK')) return;
  const today = dkStart(Date.now()), kept = (await env.GT.get(dkKey(today), 'json')) || (await env.GT.get(dkKey(today - DKDAY), 'json'));
  if (kept && Date.now() - Date.parse(kept.at(-1).Minutes5UTC + 'Z') < 30 * 60e3) return;
  const ask = (k) => getJson(dkUrl(today - (kept ? 1 : 14) * DKDAY, today + DKDAY)).catch(async (e) => { // wait as long as Energinet says, then ask again
    if (k > 3 || !/429/.test(e.message)) throw e;
    await new Promise((ok) => setTimeout(ok, (Math.min(60, e.wait || 20) + 1 + Math.random() * 2) * 1000));
    return ask(k + 1);
  });
  const { records } = await ask(0), days = {};
  for (const x of records) (days[dkKey(Date.parse(x.Minutes5UTC + 'Z'))] ||= []).push(x);
  await Promise.all(Object.entries(days).map(([k, v]) => env.GT.put(k, JSON.stringify(v), { expirationTtl: 25 * 86400 })));
}
const dkUrl = (since, until) => `https://api.energidataservice.dk/dataset/ElectricityProdex5MinRealtime?${new URLSearchParams({ start: iso(since).slice(0, 16), end: iso(until).slice(0, 16), timezone: 'UTC', limit: '0', sort: 'Minutes5UTC asc',
  columns: 'Minutes5UTC,PriceArea,ProductionLt100MW,ProductionGe100MW,OffshoreWindPower,OnshoreWindPower,SolarPower,ExchangeGreatBelt,ExchangeGermany,ExchangeNetherlands,ExchangeGreatBritain,ExchangeNorway,ExchangeSweden,BornholmSE4' })}`;
function dkFetch(span, env) {
  const { since, until } = dkSpan(span), key = `${since}-${until}`;
  if (dkDone.key === key && Date.now() - dkDone.at < 4 * 60e3) return dkDone.d;
  if (running.has(span)) return running.get(span);
  const url = dkUrl(since, until);
  // On Cloudflare the answer is kept for a few minutes, so Denmark, DK1 and DK2 together cost one request.
  // Energinet limits requests per address and says how long to wait; that is kept too, so nobody asks again before then.
  const store = globalThis.caches?.default, LIMIT = 'https://api.energidataservice.dk/limited', nap = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const p = (async () => {
    const own = span.until < Date.now() - HOUR && (await dkStored(env, span));
    if (own) return own;
    for (let k = 0; ; k++) {
      const kept = await store?.match(url);
      if (kept) return kept.json();
      const wait = Number((await store?.match(LIMIT))?.headers.get('x-until')) - Date.now();
      if (wait > 0) {
        if (k > 1 || wait > 25e3) throw new Error('api.energidataservice.dk answered 429');
        await nap(wait + Math.random() * 1500);
        continue;
      }
      try {
        const d = await getJson(url);
        await store?.put(url, new Response(JSON.stringify(d), { headers: { 'cache-control': `public, max-age=${until < Date.now() - 3 * 86400e3 ? 86400 : 240}` } }));
        return d;
      } catch (e) {
        if (!/429/.test(e.message)) throw e;
        const s = Math.min(60, e.wait + 1 || 5);
        await store?.put(LIMIT, new Response('', { headers: { 'cache-control': `public, max-age=${s}`, 'x-until': String(Date.now() + s * 1000) } }));
        if (k > 0 || s > 25) throw e;
        if (!store) await nap(s * 1000);
      }
    }
  })().then((d) => { if (!d.own) Object.assign(dkDone, { at: Date.now(), key, d }); return d; }, async (e) => { const own = await dkStored(env, span); if (!own) throw e; return own; });
  running.set(span, p);
  return p;
}
async function dk(span, env, area) {
  const d = await dkFetch(span, env);
  const rows = [], lrows = [];
  const X = ['ExchangeGreatBelt', 'ExchangeGermany', 'ExchangeNetherlands', 'ExchangeGreatBritain', 'ExchangeNorway', 'ExchangeSweden', 'BornholmSE4'];
  const P = ['ProductionGe100MW', 'ProductionLt100MW', 'OffshoreWindPower', 'OnshoreWindPower', 'SolarPower'];
  for (const r of d.records) {
    if (r.PriceArea !== area) continue;
    const ms = Date.parse(r.Minutes5UTC + 'Z');
    if (ms < span.since || ms >= span.until) continue;
    if (P.every((k) => r[k] !== null)) lrows.push([ms, P.concat(X).reduce((a, k) => a + (r[k] ?? 0), 0)]);
    rows.push([ms, 'thermal', (r.ProductionGe100MW ?? 0) + (r.ProductionLt100MW ?? 0)], [ms, 'wind_offshore', r.OffshoreWindPower],
      [ms, 'wind_onshore', r.OnshoreWindPower], [ms, 'solar', r.SolarPower]);
  }
  return build(rows, {
    resolution: 'PT5M',
    source: { name: 'Energi Data Service (Energinet)', url: 'https://www.energidataservice.dk/tso-electricity/ElectricityProdex5MinRealtime', licence: 'CC BY 4.0', credit: 'Energinet' },
    note: 'In this real-time dataset, thermal plants are not split by fuel.',
    load: { rows: lrows, resolution: 'PT5M', note: `Calculated as production plus net imports in ${area}.` },
  });
}

/* ---------------- Ireland and Northern Ireland: EirGrid / SONI Smart Grid Dashboard, 15 min ---------------- */
// Irish local time ('24-Dec-2026 00:15:00', Europe/Dublin) to UTC milliseconds.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dublin(s) {
  const [, d, mon, y, h, mi] = s.match(/(\d+)-(\w+)-(\d+) (\d+):(\d+)/);
  return localMs('Europe/Dublin', +y, MON.indexOf(mon) + 1, +d, +h, +mi);
}
async function ie({ since, until }, env, region) {
  const day = (ms) => { const d = new Date(ms); return `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`; };
  // A request for today alone is fresher than a multi-day one, so earlier days and today are asked for separately.
  const get = (from, to, areas) => getJson(`https://www.smartgriddashboard.com/api/chart/?${new URLSearchParams({ region, chartType: 'default', dateRange: 'day', dateFrom: day(from), dateTo: day(to), areas })}`);
  // The dashboard silently leaves out a measurement it could not fetch in time: ask for each missing one on its own, up to three times.
  const ask = async (from, to) => {
    const d = await get(from, to, 'demandactual,generationactual,windactual,solaractual'), rows = d.Rows || [], has = new Set(rows.map((r) => r.FieldName));
    const missing = Object.entries({ SYSTEM_DEMAND: 'demandactual', GEN_EXP: 'generationactual', WIND_ACTUAL: 'windactual' }).filter(([f]) => !has.has(f)).map(([, a]) => a);
    await Promise.all(missing.map(async (area) => {
      for (let k = 0; k < 3; k++) {
        if (k) await new Promise((ok) => setTimeout(ok, k * 3000));
        const more = (await get(from, to, area).catch(() => ({}))).Rows || [];
        if (more.length) { rows.push(...more); return; }
      }
    }));
    return { Rows: rows };
  };
  const now = Date.now(), live = until > now - 86400e3;
  const [past, today] = await Promise.all([ask(since - 86400e3, live ? now - 86400e3 : until), live ? ask(now, now) : {}]);
  const by = new Map();
  for (const r of [...(past.Rows || []), ...(today.Rows || [])]) {
    if (r.Value === null || r.Value === undefined) continue;
    const ms = dublin(r.EffectiveTime); if (ms < since) continue;
    if (!by.has(ms)) by.set(ms, {});
    by.get(ms)[r.FieldName] = r.Value;
  }
  const rows = [], lrows = [], solar = [...by.values()].some((o) => o.SOLAR_ACTUAL !== undefined); // not published for earlier years
  // At times wind and solar stop coming in while total generation goes on: more than an hour behind, those hours are given as a total without a split.
  const last = (f) => Math.max(0, ...[...by].filter(([, o]) => f.every((x) => o[x] !== undefined)).map(([ms]) => ms));
  const split = last(['GEN_EXP', 'WIND_ACTUAL', ...(solar ? ['SOLAR_ACTUAL'] : [])]), late = split && last(['GEN_EXP']) - split > HOUR;
  for (const [ms, o] of by) {
    if (o.SYSTEM_DEMAND !== undefined) lrows.push([ms, o.SYSTEM_DEMAND]);
    if (late && ms > split && o.GEN_EXP !== undefined) rows.push([ms, 'total', o.GEN_EXP]);
    if (o.GEN_EXP === undefined || o.WIND_ACTUAL === undefined || (solar && o.SOLAR_ACTUAL === undefined)) continue;
    rows.push([ms, 'wind', o.WIND_ACTUAL], [ms, 'solar', o.SOLAR_ACTUAL], [ms, 'rest', Math.max(0, o.GEN_EXP - o.WIND_ACTUAL - (o.SOLAR_ACTUAL || 0))]);
  }
  if (!rows.length) throw new Error('www.smartgriddashboard.com left out part of the data'); // the last good copy is better than a gap
  const op = region === 'NI' ? 'SONI' : 'EirGrid';
  return build(rows, {
    whole: late, resolution: 'PT15M',
    source: { name: `Smart Grid Dashboard (${op})`, url: 'https://www.smartgriddashboard.com', licence: 'Open Data Licence', credit: op },
    note: `${region === 'NI' ? 'Northern Ireland' : 'Republic of Ireland'}, part of the all-island market (SEM). The dashboard splits out wind and solar only; "All other sources" is total generation minus wind and solar.${late ? ` Its wind and solar have not been published since ${iso(split).slice(0, 16).replace('T', ' ')} UTC, so later hours are the measured total only.` : ''}`,
    load: { rows: lrows, resolution: 'PT15M', note: 'System demand.' },
  });
}

/* ---------------- Finland: Fingrid Open Data, 3 min (needs a free Fingrid API key) ---------------- */
const FINGRID = { 181: 'wind', 188: 'nuclear', 191: 'hydro', 201: 'thermal', 202: 'thermal', 205: 'other' };
// Load and wind are also published per quarter of an hour; that fills the times at which the real-time measurements are missing.
const QUARTERS = { 124: 'load', 75: 'wind' };
async function fi({ since, until }, env) {
  if (!env?.FINGRID_KEY) throw Object.assign(new Error('Fingrid API key not set yet'), { status: 503 });
  const rows = [], lrows = [], quarters = [];
  // An answer holds at most 20,000 readings, which is just under six days; longer periods are read in parts, one after the other.
  // In early 2024 every reading was published twice, so a part can still be too long: then the next page is read as well.
  for (let a = since, page = 1; a < until;) {
    const b = Math.min(until, a + 5 * 24 * HOUR);
    const q = new URLSearchParams({ datasets: '181,188,191,193,201,202,205,124,75', startTime: iso(a), endTime: iso(b), format: 'json', oneRowPerTimePeriod: 'false', pageSize: '20000', page: String(page), locale: 'en' });
    // Fingrid turns away questions that follow each other within about two seconds
    const ask = () => getJson(`https://data.fingrid.fi/api/data?${q}`, { headers: { 'x-api-key': env.FINGRID_KEY } }), nap = (ms) => new Promise((ok) => setTimeout(ok, ms));
    if (a > since || page > 1) await nap(2500);
    const d = await ask().catch((e) => { if (!/429/.test(e.message)) throw e; return nap(4000).then(ask); });
    for (const r of d.data || []) {
      const ms = Date.parse(r.startTime);
      if (ms < a || ms >= b) continue;
      if (r.datasetId === 193) lrows.push([ms, r.value]); else if (QUARTERS[r.datasetId]) quarters.push([ms, QUARTERS[r.datasetId], r.value]);
      else if (FINGRID[r.datasetId]) rows.push([ms, FINGRID[r.datasetId], r.value]);
    }
    if (d.data?.length === 20000) page++; else { page = 1; a += 5 * 24 * HOUR; }
  }
  const step = (ms) => Math.floor(ms / 180e3), known = { load: new Set(lrows.map((r) => step(r[0]))), wind: new Set(rows.filter((r) => r[1] === 'wind').map((r) => step(r[0]))) };
  for (const [from, what, v] of quarters) for (let ms = from; ms < from + 900e3; ms += 180e3) {
    if (known[what].has(step(ms)) || ms >= until) continue;
    if (what === 'load') lrows.push([ms, v]); else rows.push([ms, 'wind', v]);
  }
  return build(rows, {
    resolution: 'PT3M',
    source: { name: 'Fingrid Open Data', url: 'https://data.fingrid.fi', licence: 'CC BY 4.0', credit: 'Fingrid' },
    note: 'Real-time measurements. Thermal is combined heat and power (district heating and industry); solar is not measured in real time.',
    load: { rows: lrows, resolution: 'PT3M', note: 'Electricity consumption in Finland.' },
  });
}

/* ---------------- Australia: AEMO NEMWEB, 5 min, per NEM region ---------------- */
// The live site reads a store the Worker fills every 5 minutes (collectAU, KV binding GT).
// The local preview has no store, so it collects the last 6 hours straight from NEMWEB.
const auShared = { at: 0, p: null, state: null };
function auState(env) {
  if (env?.GT) return env.GT.get('au:nem', 'json'); // never shared between requests, see dkFetch
  if (auShared.p && Date.now() - auShared.at < 60e3) return auShared.p;
  let p;
  if (globalThis.GT_DEV_PROXY) p = auCollect(auShared.state, getRaw, auShared.state ? 4 : 72).then(({ state }) => (auShared.state = state));
  else return Promise.reject(Object.assign(new Error('Australian data store not set up yet'), { status: 503 }));
  Object.assign(auShared, { at: Date.now(), p });
  p.catch(() => { if (auShared.p === p) auShared.p = null; });
  return p;
}
export async function collectAU(env) {
  const { state, added } = await auCollect(await env.GT.get('au:nem', 'json'), getRaw, 8);
  if (added) await env.GT.put('au:nem', JSON.stringify(state));
  return added;
}
async function au({ since }, env, region) {
  const { rows, lrows } = auRows(await auState(env), region, since);
  if (!rows.length) throw Object.assign(new Error('Australian data is still being collected, not set up yet'), { status: 503 });
  return build(rows, {
    resolution: 'PT5M',
    source: { name: 'AEMO NEMWEB', url: 'https://nemweb.com.au', licence: 'AEMO copyright permissions: any purpose, with credit', credit: 'Australian Energy Market Operator (AEMO)' },
    note: `${AU_REGIONS[region]}. Output of grid-connected plants (AEMO dispatch SCADA), by the fuel AEMO lists for each unit. Solar includes AEMO's estimate of rooftop panels; batteries show net output. AEMO does not endorse GridTrackr.`,
    load: { rows: lrows, resolution: 'PT5M', note: 'Operational demand (TOTALDEMAND), plus the demand met by rooftop solar.' },
  });
}

// Western Australia has a market and files of its own (see wa.js). The preview collects the last hours itself.
const waShared = { at: 0, p: null, state: null };
function waState(env) {
  if (env?.GT) return env.GT.get('au:wa', 'json'); // never shared between requests, see dkFetch
  if (waShared.p && Date.now() - waShared.at < 60e3) return waShared.p;
  if (!globalThis.GT_DEV_PROXY) return Promise.reject(Object.assign(new Error('Australian data store not set up yet'), { status: 503 }));
  const p = waCollect(waShared.state, 6).then(({ state }) => (waShared.state = state));
  Object.assign(waShared, { at: Date.now(), p });
  p.catch(() => { if (waShared.p === p) waShared.p = null; });
  return p;
}
export async function collectWA(env, off = []) {
  if (off.includes('AU')) return;
  const { state, added } = await waCollect(await env.GT.get('au:wa', 'json'), 10);
  if (added) await env.GT.put('au:wa', JSON.stringify(state));
}
async function wa({ since }, env) {
  const rows = [], lrows = [];
  for (const [k, o] of Object.entries((await waState(env))?.iv || {})) {
    if (+k < since) continue;
    for (const [f, v] of Object.entries(o)) rows.push([+k, f, v]);
    lrows.push([+k, Object.values(o).reduce((a, b) => a + b, 0)]);
  }
  if (!rows.length) throw Object.assign(new Error('Western Australian data is still being collected, not set up yet'), { status: 503 });
  return build(rows, {
    resolution: 'PT5M',
    source: { name: 'AEMO', url: 'https://data.wa.aemo.com.au', licence: 'AEMO copyright permissions: any purpose, with credit', credit: 'Australian Energy Market Operator (AEMO)' },
    note: 'Western Australia, the south-west grid. Output of the grid-connected plants, by fuel; batteries show net output. Rooftop solar is not included here: AEMO estimates it about four days later, and it is in the daily history. AEMO does not endorse GridTrackr.',
    load: { rows: lrows, resolution: 'PT5M', note: 'Demand met by the grid, without what rooftop solar covers. This grid has no links to others, so it equals the output of the plants.' },
  });
}

/* ---------------- Brazil: ONS open data, hourly, per subsystem; about two days behind ---------------- */
const BR = 'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/balanco_energia_subsistema_ho/BALANCO_ENERGIA_SUBSISTEMA_';
const BR_COLS = { 3: 'hydro', 4: 'thermal', 5: 'wind', 6: 'solar' }; // id; name; local time; hydro; thermal; wind; solar; load; exchange
const brTime = (s) => Date.parse(s.replace(' ', 'T') + '-03:00'); // Brasilia time, the start of the hour
async function brPart(year, range) {
  const r = await fetch(`${BR}${year}.csv`, { headers: { range: `bytes=${range}`, 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`ONS answered ${r.status}`);
  return { size: Number(r.headers.get('content-range')?.split('/')[1]), lines: (await r.text()).split('\n').slice(1).map((l) => l.trim().split(';')).filter((c) => c.length > 7 && /^\d{4}-\d\d-\d\d \d\d:/.test(c[2])) };
}
async function br({ since, until }, env, sub) {
  // One file per year, in order of time: read its end to see how far it goes, then only the part that is needed.
  const rows = [], lrows = [], live = until > Date.now(), asked = since, Y = (ms) => new Date(ms - 3 * HOUR).getUTCFullYear();
  if (live) since -= 4 * 24 * HOUR; // so that the live view has its two days too
  for (let year = Y(since); year <= Y(Math.min(until, Date.now()) - 1); year++) {
    const tail = await brPart(year, '-3000');
    if (!tail?.lines.length) continue;
    const a = Date.UTC(year, 0, 1, 3), z = brTime(tail.lines.at(-1)[2]) + HOUR, at = (ms) => (ms - a) / (z - a);
    if (since >= z) continue;
    const from = Math.max(0, Math.floor((at(since) - 0.03) * tail.size)), to = Math.min(tail.size - 1, Math.ceil((at(until) + 0.03) * tail.size));
    for (const c of (await brPart(year, `${from}-${to}`)).lines) {
      if (c[0].trim() !== sub) continue;
      const ms = brTime(c[2]);
      if (ms < since || ms >= until) continue;
      for (const [k, f] of Object.entries(BR_COLS)) if (c[k] !== '') rows.push([ms, f, Number(c[k])]);
      if (c[7] !== '') lrows.push([ms, Number(c[7])]);
    }
  }
  // The newest days from ONS's live page, which is minutes old; they also replace the file's own newest day, where solar on roofs is still missing.
  const own = perHour(await liveOf(sub === 'SIN' ? 'BR' : `BR-${sub}`, { since, until }, env)), mine = new Set(own.map(([ms]) => ms));
  if (mine.size) {
    for (const list of [rows, lrows]) list.splice(0, list.length, ...list.filter((r) => !mine.has(r[0])));
    for (const [ms, { load, ...o }] of own) { lrows.push([ms, load]); for (const [f, v] of Object.entries(o)) rows.push([ms, f, v]); }
  }
  if (live) { const last = Math.max(0, ...lrows.map((r) => r[0])), keep = (r) => r[0] > Math.min(asked - 1, last - 48 * HOUR); return brOut(rows.filter(keep), lrows.filter(keep), mine.size); }
  return brOut(rows, lrows, mine.size);
}
const brOut = (rows, lrows, live) => build(rows, {
  resolution: 'PT1H',
  source: { name: 'ONS', url: 'https://dados.ons.org.br', licence: live ? 'No licence stated by the source for its live figures' : 'CC BY', credit: 'Operador Nacional do Sistema Elétrico (ONS)' },
  note: 'Live figures collected by GridTrackr since 27 December 2026; the hourly file before that. Thermal includes nuclear, solar includes roofs.',
  load: { rows: lrows, resolution: 'PT1H', note: 'Load of the interconnected system.' },
});

/* ---------------- Taiwan: Taipower open data, every 10 minutes ---------------- */
// Taipower only publishes the current moment, so the Worker keeps it in the store: one entry per UTC day, tw:2026-12-26.
const TW = 'https://service.taipower.com.tw/data/opendata/apply/file';
const TW_FUELS = [['核能', 'nuclear'], ['燃氣', 'gas'], ['燃煤', 'coal'], ['汽電共生', 'thermal'], ['燃料油', 'oil'], ['輕油', 'oil'], ['太陽能', 'solar'], ['風力', 'wind'], ['水力', 'hydro']];
function twFuel(type, name) {
  if (type.includes('負載')) return null; // storage that is charging
  if (type.includes('儲能')) return name.includes('電池') ? 'storage' : 'pumped_storage';
  if (type.includes('其它再生')) return name.includes('地熱') ? 'geothermal' : name.includes('生質') ? 'biomass' : 'other';
  return TW_FUELS.find(([w]) => type.includes(w))?.[1] || 'other';
}
export async function collectTW(env) {
  const read = async (id) => JSON.parse((await getRaw(`${TW}/${id}/001.json`, 'text')).replace(/^\uFEFF/, ''));
  const [d, l] = await Promise.all([read('d006001'), read('d006020').catch(() => null)]);
  const ms = Math.floor(Date.parse(d.DateTime + '+08:00') / 600e3) * 600e3, key = `tw:${iso(ms).slice(0, 10)}`;
  const day = (await env.GT.get(key, 'json')) || {};
  if (day[ms]) return false;
  const o = {};
  for (const r of d.aaData) {
    const [type, name, , mw] = Object.values(r), f = !name.includes('小計') && twFuel(type, name), v = Number(mw);
    if (f && Number.isFinite(v)) o[f] = Math.round(((o[f] || 0) + v) * 10) / 10;
  }
  const load = Number(l?.records?.[0]?.curr_load) * 10; // given in units of 10 MW
  if (load > 0) o.load = Math.round(load);
  day[ms] = o;
  await env.GT.put(key, JSON.stringify(day));
  return true;
}
async function tw({ since, until }, env) {
  if (!env?.GT) throw Object.assign(new Error('Taiwanese data store not set up yet'), { status: 503 });
  const days = [];
  for (let d = Math.floor(since / 864e5) * 864e5; d < Math.min(until, Date.now() + HOUR); d += 864e5) days.push(env.GT.get(`tw:${iso(d).slice(0, 10)}`, 'json'));
  const rows = [], lrows = [];
  for (const day of await Promise.all(days)) for (const [k, { load, ...o }] of Object.entries(day || {})) {
    const ms = Number(k);
    if (ms < since || ms >= until) continue;
    for (const [f, v] of Object.entries(o)) rows.push([ms, f, v]);
    if (load) lrows.push([ms, load]);
  }
  return build(rows, {
    resolution: 'PT10M',
    source: { name: 'Taiwan Power Company', url: 'https://data.gov.tw/en/datasets/8931', licence: 'Open Government Data License, version 1.0', credit: 'Taiwan Power Company' },
    note: 'Collected by GridTrackr since 26 December 2026. Net generation of each unit, added up by fuel; thermal is combined heat and power.',
    load: { rows: lrows, resolution: 'PT10M', note: 'System load.' },
  });
}

/* ---------------- New Zealand: Electricity Authority (EMI), half-hourly, per island; about a day behind ---------------- */
// The source files are too large to read on request. scripts/nz.py turns them into one small file per month (NZ time) every morning.
async function nz(period, env, island) {
  const { rows, lrows } = await months('nz', island, 30, 13, period, env);
  return build(rows, {
    resolution: 'PT30M',
    source: { name: 'Electricity Authority (EMI)', url: 'https://www.emi.ea.govt.nz', licence: 'CC BY 4.0', credit: 'Electricity Authority Te Mana Hiko' },
    note: 'Published about a day later. Dispatched output at first, replaced by metered output after about a month.',
    load: { rows: lrows, resolution: 'PT30M', note: 'Load on the national grid, from November 2026.' },
  });
}

// The country as a whole: after the Authority's newest half hour, generation goes on with Transpower's live figures.
async function newZealand(span, env, zones) {
  const own = await liveOf('NZ', span, env), old = await zones(), settled = Math.max(0, ...old.t.map((x) => Date.parse(x)));
  const fresh = own.filter(([ms]) => ms > settled);
  if (!fresh.length) return old;
  const from = span.until > Date.now() ? Math.min(span.since - 1, fresh.at(-1)[0] - 48 * HOUR) : -Infinity, rows = fresh.flatMap(([ms, o]) => Object.entries(o).map(([f, v]) => [ms, f, v]));
  for (const [f, v] of Object.entries(old.series)) v.forEach((x, i) => rows.push([Date.parse(old.t[i]), f, x]));
  return build(rows.filter(([ms]) => ms > from), {
    whole: true, resolution: 'PT30M',
    source: { name: 'Electricity Authority (EMI) + Transpower', url: 'https://www.emi.ea.govt.nz', licence: 'CC BY 4.0 (EMI) + No licence stated by the source (Transpower)', credit: 'Electricity Authority Te Mana Hiko, Transpower (em6)' },
    note: 'Dispatched output (Electricity Authority), then live figures from Transpower, collected by GridTrackr since 28 December 2026. Live, co-generation is in other.',
    load: old.load && { rows: old.load.t.map((x, i) => [Date.parse(x), old.load.mw[i]]).filter(([ms]) => ms > from), resolution: old.load.resolution, note: old.load.note },
  });
}

/* ---------------- Greece: IPTO (ADMIE), hourly, published the next morning ---------------- */
// Spreadsheets, one per day. scripts/gr.py turns them into one small file per month (Greek time) every morning.
async function gr(period, env) {
  const { rows, lrows } = await months('gr', 'GR', 60, 3, period, env);
  return build(rows, {
    resolution: 'PT1H', source: { name: 'IPTO (ADMIE)', url: 'https://www.admie.gr/en/market/market-statistics/detail-data', licence: 'No licence stated by the source', credit: 'IPTO (ADMIE)' },
    note: 'Published the next morning. Plants on the transmission grid, plus small renewable and combined heat and power plants on the local grids.',
    load: { rows: lrows, resolution: 'PT1H', note: 'Load on the transmission grid plus what small plants on the local grids supply. Pumping is left out.' },
  });
}

/* ---------------- North Macedonia: MEPSO, hourly, published the next day ---------------- */
// One PDF per day. scripts/mk.py turns them into one small file per month (Skopje time).
async function mk(period, env) {
  const { rows, lrows } = await months('mk', 'MK', 60, 2, period, env);
  return build(rows, {
    resolution: 'PT1H', source: { name: 'MEPSO', url: 'https://www.mepso.com.mk/', licence: 'No licence stated by the source', credit: 'MEPSO' },
    note: 'Published the next day. Other is what small plants on the local grids send up to the main grid.',
    load: { rows: lrows, resolution: 'PT1H', note: 'Delivered to local grids and large users, plus grid losses.' },
  });
}

/* ---------------- Bangladesh: Power Grid Bangladesh, hourly, a few hours behind ---------------- */
// scripts/bd.py reads the operator's page every four hours into one small file per month (Bangladesh time).
async function bd(period, env) {
  const { rows, lrows } = await months('bd', 'BD', 60, 6, period, env);
  return build(rows, {
    resolution: 'PT1H', source: { name: 'Power Grid Bangladesh', url: 'https://erp.powergrid.gov.bd/w/generations/view_generations', licence: 'No licence stated by the source', credit: 'Power Grid Bangladesh PLC' },
    note: 'Reading on the hour. Imports from India and Nepal are not generation.', load: { rows: lrows, resolution: 'PT1H', note: 'Everything supplied, imports from India and Nepal included.' },
  });
}

// Readings from this site's own monthly files, public/data/<dir>. ahead: hours the source's clock is ahead of UTC.
async function months(dir, zone, step, ahead, { since, until }, env) {
  const live = until > Date.now(), asked = since, rows = [], lrows = [];
  if (live) since -= 5 * 24 * HOUR; // so that the live view has its two days too
  const list = [], end = Math.min(until, Date.now()) + ahead * HOUR;
  for (let d = new Date(since); d <= end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) list.push(iso(d.getTime()).slice(0, 7));
  await Promise.all(list.map(async (m) => {
    const path = `/data/${dir}/${m}.json`, r = await (env?.ASSETS ? env.ASSETS.fetch(`https://gridtrackr.com${path}`) : fetch(path));
    if (!r.ok) return;
    const { t0, zones } = await r.json(), a = Date.parse(t0);
    for (const [f, v] of Object.entries(zones[zone])) v.forEach((mw, i) => {
      const ms = a + i * step * 60e3;
      if (mw !== null && ms >= since && ms < until) (f === 'load' ? lrows.push([ms, mw]) : rows.push([ms, f, mw]));
    });
  }));
  const last = live ? Math.min(asked - 1, rows.reduce((m, r) => Math.max(m, r[0]), 0) - 48 * HOUR) : -Infinity, keep = (r) => r[0] > last;
  return { rows: rows.filter(keep), lrows: lrows.filter(keep) };
}

/* ---------------- United States: EIA-930, hourly (needs a free EIA API key) ---------------- */
const EIA = { COL: 'coal', NG: 'gas', NUC: 'nuclear', OIL: 'oil', WAT: 'hydro', PS: 'pumped_storage', SUN: 'solar', SNB: 'solar', WND: 'wind', GEO: 'geothermal', BAT: 'storage', OTH: 'other' };
const US_REGIONS = { CAL: ['California', 'Pacific'], CAR: ['Carolinas', 'Eastern'], CENT: ['Central', 'Central'], FLA: ['Florida', 'Eastern'], MIDA: ['Mid-Atlantic', 'Eastern'], MIDW: ['Midwest', 'Central'], NE: ['New England', 'Eastern'], NY: ['New York', 'Eastern'], NW: ['Northwest', 'Pacific'], SE: ['Southeast', 'Central'], SW: ['Southwest', 'Arizona'], TEN: ['Tennessee', 'Central'], TEX: ['Texas', 'Central'] }; // name, and the time zone of its days
async function us({ since, until }, env, respondent) {
  // Local preview only: EIA's shared DEMO_KEY (low rate limit). The live site needs the EIA_KEY secret.
  const key = env?.EIA_KEY || (globalThis.GT_DEV_PROXY ? 'DEMO_KEY' : null);
  if (!key) throw Object.assign(new Error('EIA API key not set yet'), { status: 503 });
  if (respondent === 'NY' && until > Date.now() && since > Date.now() - 8 * 24 * HOUR) try { return await newYork(since); } catch (e) { console.error('NYISO', e.message); } // then EIA's, a day older
  const at = (r) => Date.parse(r.period + ':00Z') - HOUR; // EIA names an hour by its end
  const q = new URLSearchParams({ api_key: key, frequency: 'hourly', 'data[0]': 'value', 'facets[respondent][]': respondent,
    start: iso(since - (until > Date.now() - HOUR ? 48 * HOUR : 0) + HOUR).slice(0, 13), end: iso(until).slice(0, 13), 'sort[0][column]': 'period', 'sort[0][direction]': 'asc', length: '5000' });
  const d = await getJson(`https://api.eia.gov/v2/electricity/rto/fuel-type-data/data/?${q}`);
  const rows = d.response.data.map((r) => [at(r), EIA[r.fueltype] || 'other', Number(r.value)]);
  q.set('facets[type][]', 'D');
  const ld = await getJson(`https://api.eia.gov/v2/electricity/rto/region-data/data/?${q}`);
  const lrows = ld.response.data.map((r) => [at(r), Number(r.value)]);
  return build(rows, {
    resolution: 'PT1H',
    source: { name: 'U.S. EIA Hourly Electric Grid Monitor (EIA-930)', url: 'https://www.eia.gov/electricity/gridmonitor/', licence: 'Public domain', credit: 'U.S. Energy Information Administration' },
    note: `${respondent === 'US48' ? 'EIA total for the Lower 48 states (Alaska and Hawaii are not in EIA-930).' : US_REGIONS[respondent] ? `EIA region ${US_REGIONS[respondent][0]}.` : `EIA-930 balancing authority ${respondent}.`} Generation by fuel is published about a day after demand, so this chart covers four days.`,
    load: { rows: lrows, resolution: 'PT1H', note: 'Demand.' },
  });
}

// New York's live view straight from its grid operator, every 5 minutes; EIA has the sources only once a day. Plants that burn either gas or oil run on gas nearly always.
const NYISO = { 'Dual Fuel': 'gas', 'Natural Gas': 'gas', 'Other Fossil Fuels': 'oil', Nuclear: 'nuclear', Hydro: 'hydro', Wind: 'wind', 'Other Renewables': 'other', 'Energy Storage': 'storage' };
async function newYork(since) {
  const days = [], M5 = 300e3, sums = new Map(), load = new Map();
  for (let ms = since; ms < Date.now() + 24 * HOUR; ms += 24 * HOUR) { const d = localDay(Math.min(ms, Date.now()), 'America/New_York').map((x) => String(x).padStart(2, '0')).join(''); if (!days.includes(d)) days.push(d); }
  const read = async (name, d) => {
    const lines = (await getRaw(`https://mis.nyiso.com/public/csv/${name}/${d}${name}.csv`, 'text')).replace(/"/g, '').trim().split(/\r?\n/).slice(1);
    return lines.map((l) => l.split(',')).map(([t, zone, ...x]) => { const [M, D, Y, h, mi] = t.match(/\d+/g).map(Number); return [Math.ceil((Date.UTC(Y, M - 1, D, h + (zone === 'EDT' ? 4 : 5), mi)) / M5) * M5 - M5, ...x]; }); // a reading is stamped at its end
  };
  await Promise.all(days.map(async (d, i) => {
    const [gen, use] = await Promise.all(['rtfuelmix', 'pal'].map((name) => read(name, d).catch((e) => { if (i === days.length - 1 && i) return []; throw e; }))); // just after midnight today's file is not there yet
    for (const [ms, name, mw] of gen) { const f = NYISO[name] || 'other', k = `${ms} ${f}`, seen = sums.get(k) || sums.set(k, { ms, f, by: {} }).get(k); seen.by[name] = Number(mw); }
    for (const [ms, name, , mw] of use) if (mw !== '' && mw !== undefined) (load.get(ms) || load.set(ms, {}).get(ms))[name] = Number(mw);
  }));
  const add = (o) => Object.values(o).reduce((t, x) => t + x, 0), keep = (r) => r[0] >= since;
  const rows = [...sums.values()].map(({ ms, f, by }) => [ms, f, add(by)]).filter(keep);
  if (!rows.length) throw new Error('no figures');
  return build(rows, {
    resolution: 'PT5M', source: { name: 'NYISO', url: 'https://www.nyiso.com/real-time-dashboard', licence: 'No licence stated', credit: 'New York Independent System Operator' },
    note: 'Real-time figures. Gas includes plants that can burn gas or oil. Solar is not measured separately.',
    load: { rows: [...load].filter(([, o]) => Object.keys(o).length === 11).map(([ms, o]) => [ms, add(o)]).filter(keep), resolution: 'PT5M', note: 'Actual load of the 11 areas.' },
  });
}

// US balancing authorities in EIA-930 (the 13 EIA regions and the US48 total are left out; US48 is the country total).
const US_BAS = {"AEC": "PowerSouth Energy Cooperative", "AECI": "Associated Electric Cooperative, Inc.", "AVA": "Avista Corporation", "AVRN": "Avangrid Renewables, LLC", "AZPS": "Arizona Public Service Company", "BANC": "Balancing Authority of Northern California", "BHBA": "Black Hills Energy", "BPAT": "Bonneville Power Administration", "CHPD": "Public Utility District No. 1 of Chelan County", "CISO": "California Independent System Operator", "CPLE": "Duke Energy Progress East", "CPLW": "Duke Energy Progress West", "DEAA": "Arlington Valley, LLC", "DOPD": "PUD No. 1 of Douglas County", "DUK": "Duke Energy Carolinas", "EEI": "Electric Energy, Inc.", "EPE": "El Paso Electric Company", "ERCO": "Electric Reliability Council of Texas, Inc.", "FMPP": "Florida Municipal Power Pool", "FPC": "Duke Energy Florida, Inc.", "FPL": "Florida Power & Light Co.", "GCPD": "Public Utility District No. 2 of Grant County, Washington", "GLHB": "GridLiance", "GRID": "Gridforce Energy Management, LLC", "GRIF": "Griffith Energy, LLC", "GVL": "Gainesville Regional Utilities", "GWA": "NaturEner Power Watch, LLC", "HGMA": "New Harquahala Generating Company, LLC", "HST": "City of Homestead", "IID": "Imperial Irrigation District", "IPCO": "Idaho Power Company", "ISNE": "ISO New England", "JEA": "JEA", "LDWP": "Los Angeles Department of Water and Power", "LGEE": "LG&E and KU Services Company as agent for Louisville Gas and Electric Company and Kentucky Utilities Company", "MISO": "Midcontinent Independent System Operator, Inc.", "NEVP": "Nevada Power Company", "NSB": "Utilities Commission of New Smyrna Beach", "NWMT": "NorthWestern Corporation", "NYIS": "New York Independent System Operator", "PACE": "PacifiCorp East", "PACW": "PacifiCorp West", "PGE": "Portland General Electric Company", "PJM": "PJM Interconnection, LLC", "PNM": "Public Service Company of New Mexico", "PSCO": "Public Service Company of Colorado", "PSEI": "Puget Sound Energy, Inc.", "SC": "South Carolina Public Service Authority", "SCEG": "Dominion Energy South Carolina, Inc.", "SCL": "Seattle City Light", "SEC": "Seminole Electric Cooperative", "SEPA": "Southeastern Power Administration", "SIKE": "Sikeston Board of Municipal Utilities", "SOCO": "Southern Company Services, Inc. - Trans", "SPA": "Southwestern Power Administration", "SRP": "Salt River Project Agricultural Improvement and Power District", "SWPP": "Southwest Power Pool", "SWPW": "Southwest Power Pool West Balancing Authority Area", "TAL": "City of Tallahassee", "TEC": "Tampa Electric Company", "TEPC": "Tucson Electric Power", "TIDC": "Turlock Irrigation District", "TPWR": "City of Tacoma, Department of Public Utilities, Light Division", "TVA": "Tennessee Valley Authority", "WACM": "Western Area Power Administration - Rocky Mountain Region", "WALC": "Western Area Power Administration - Desert Southwest Region", "WAUW": "Western Area Power Administration - Upper Great Plains West", "WWA": "NaturEner Wind Watch, LLC", "YAD": "Alcoa Power Generating, Inc. - Yadkin Division"};

// Every zone we can read; those in public/js/off.js are switched off.
const ALL = {
  DE: { country: 'DE', name: 'Germany', fn: de, arg: 'DE' },
  LU: { country: 'LU', name: 'Luxembourg', fn: de, arg: 'LU' },
  AT: { country: 'AT', name: 'Austria', fn: de, arg: 'AT' },
  'DE-LU': { country: 'DE-LU', name: 'Germany and Luxembourg (bidding zone)', fn: de, arg: 'DE-LU' }, // one price zone; not part of any country total
  FR: { country: 'FR', name: 'France (mainland)', fn: fr },
  'GB-GBN': { country: 'GB', name: 'Great Britain', fn: gb },
  BE: { country: 'BE', name: 'Belgium', fn: be, newest: true },
  DK1: { country: 'DK', name: 'Denmark West', fn: dk, arg: 'DK1' },
  DK2: { country: 'DK', name: 'Denmark East', fn: dk, arg: 'DK2' },
  IE: { country: 'IE', name: 'Ireland', fn: ie, arg: 'ROI' },
  'GB-NIR': { country: 'GB', name: 'Northern Ireland', fn: ie, arg: 'NI' },
  FI: { country: 'FI', name: 'Finland', fn: fi },
  ...Object.fromEntries(['NO1', 'NO2', 'NO3', 'NO4', 'NO5', 'SE1', 'SE2', 'SE3', 'SE4'].map((z) => [z, { country: z.slice(0, 2), name: `${z[0] === 'N' ? 'Norway' : 'Sweden'} ${z}`, fn: nordic, arg: z, newest: true }])),
  EE: { country: 'EE', name: 'Estonia', fn: ee },
  GR: { country: 'GR', name: 'Greece', fn: gr },
  LT: { country: 'LT', name: 'Lithuania', fn: stored, arg: 'LT' },
  PL: { country: 'PL', name: 'Poland', fn: pl },
  CZ: { country: 'CZ', name: 'Czech Republic', fn: cz },
  HU: { country: 'HU', name: 'Hungary', fn: hu },
  SI: { country: 'SI', name: 'Slovenia', fn: si },
  IT: { country: 'IT', name: 'Italy', fn: it, within: true }, // the whole country, from Terna; its seven market zones are what Terna sends to ENTSO-E
  ...Object.fromEntries(Object.entries(IT_ZONES).map(([name, id]) => [`IT-${id}`, { country: 'IT', name: `${name} Italy`.replace(/^(Calabria|Sicily|Sardinia) Italy$/, '$1'), fn: italianZone, arg: id }])),
  RS: { country: 'RS', name: 'Serbia', fn: rs },
  ME: { country: 'ME', name: 'Montenegro', fn: me },
  PT: { country: 'PT', name: 'Portugal (mainland)', fn: pt },
  ES: { country: 'ES', name: 'Spain (mainland)', fn: es },
  SK: { country: 'SK', name: 'Slovakia', fn: sk },
  MK: { country: 'MK', name: 'North Macedonia', fn: mk },
  RO: { country: 'RO', name: 'Romania', fn: stored, arg: 'RO' },
  BG: { country: 'BG', name: 'Bulgaria', fn: bg },
  BA: { country: 'BA', name: 'Bosnia and Herzegovina', fn: stored, arg: 'BA' },
  ...Object.fromEntries(Object.entries(AU_REGIONS).map(([id, name]) => [`AU-${id}`, { country: 'AU', name, fn: au, arg: id }])),
  'AU-WA': { country: 'AU', name: 'Western Australia', fn: wa },
  // EIA's 13 regions, which together are the Lower 48; the single operators (balancing authorities) lie within them.
  ...Object.fromEntries(Object.entries(US_REGIONS).map(([id, [name, daily]]) => [`US-${id}`, { country: 'US', name, fn: us, arg: id, daily }])),
  'BR-N': { country: 'BR', name: 'North', fn: br, arg: 'N' },
  'BR-NE': { country: 'BR', name: 'Northeast', fn: br, arg: 'NE' },
  'BR-SE': { country: 'BR', name: 'Southeast and Central-West', fn: br, arg: 'SE' },
  'BR-S': { country: 'BR', name: 'South', fn: br, arg: 'S' },
  TW: { country: 'TW', name: 'Taiwan', fn: tw },
  UY: { country: 'UY', name: 'Uruguay', fn: uy },
  PE: { country: 'PE', name: 'Peru', fn: pe },
  IN: { country: 'IN', name: 'India', fn: india },
  BD: { country: 'BD', name: 'Bangladesh', fn: bd },
  GE: { country: 'GE', name: 'Georgia', fn: stored, arg: 'GE' },
  CY: { country: 'CY', name: 'Cyprus', fn: cy },
  LV: { country: 'LV', name: 'Latvia', fn: lv },
  AX: { country: 'AX', name: 'Åland', fn: stored, arg: 'AX' },
  CR: { country: 'CR', name: 'Costa Rica', fn: cr },
  BO: { country: 'BO', name: 'Bolivia', fn: bo },
  GT: { country: 'GT', name: 'Guatemala', fn: gt },
  BB: { country: 'BB', name: 'Barbados', fn: bb },
  EC: { country: 'EC', name: 'Ecuador', fn: stored, arg: 'EC' },
  PA: { country: 'PA', name: 'Panama', fn: stored, arg: 'PA' },
  NI: { country: 'NI', name: 'Nicaragua', fn: stored, arg: 'NI' },
  TR: { country: 'TR', name: 'Turkey', fn: stored, arg: 'TR' },
  MN: { country: 'MN', name: 'Mongolia', fn: mn },
  LK: { country: 'LK', name: 'Sri Lanka', fn: lk },
  KR: { country: 'KR', name: 'South Korea', fn: kr },
  JP: { country: 'JP', name: 'Japan', fn: stored, arg: 'JP' },
  PH: { country: 'PH', name: 'Philippines', fn: stored, arg: 'PH' },
  TH: { country: 'TH', name: 'Thailand', fn: th },
  NG: { country: 'NG', name: 'Nigeria', fn: ng },
  DO: { country: 'DO', name: 'Dominican Republic', fn: dominican },
  PR: { country: 'PR', name: 'Puerto Rico', fn: stored, arg: 'PR' },
  FO: { country: 'FO', name: 'Faroe Islands', fn: fo },
  ...Object.fromEntries(Object.entries(MX).map(([id, [, name]]) => [`MX-${id}`, { country: 'MX', name, fn: stored, arg: `MX-${id}` }])),
  HR: { country: 'HR', name: 'Croatia', fn: stored, arg: 'HR' },
  ...Object.fromEntries(Object.entries({ ON: 'Ontario', QC: 'Quebec', AB: 'Alberta', NB: 'New Brunswick', NS: 'Nova Scotia', NL: 'Newfoundland and Labrador', PE: 'Prince Edward Island', YT: 'Yukon' }).map(([id, name]) => [`CA-${id}`, { country: 'CA', name, fn: ca, arg: id }])),
  ...Object.fromEntries(Object.entries({ RE: 'Réunion', GP: 'Guadeloupe', GF: 'French Guiana', MQ: 'Martinique', COR: 'Corsica' }).map(([id, name]) => [id, { country: id, name, fn: stored, arg: id }])),
  'NZ-N': { country: 'NZ', name: 'North Island', fn: nz, arg: 'N' },
  'NZ-S': { country: 'NZ', name: 'South Island', fn: nz, arg: 'S' },
  ...Object.fromEntries(Object.entries(US_BAS).map(([id, name]) => [`US-${id}`, { country: 'US', name, fn: us, arg: id, within: true }])),
};
export const ZONES = Object.fromEntries(Object.entries(ALL).filter(([, z]) => !OFF.includes(z.country)));
// Countries whose operator publishes its own total; used instead of adding the zones up.
const COUNTRY_TOTAL = { US: { fn: us, arg: 'US48' }, BR: { fn: br, arg: 'SIN' }, IT: { fn: it },
  SE: { fn: sweden, recent: LIVE_FOR, zones: true }, NZ: { fn: newZealand, recent: LIVE_FOR, zones: true },
  NO: { fn: statnett, recent: SETTLED } }; // only for this long back; before that the zones are added up
const APART = ['CA']; // the provinces publish different things, so adding them up would give a wrong total
export const COUNTRY_NAMES = { CA: 'Canada', MX: 'Mexico', DE: 'Germany', GR: 'Greece', LU: 'Luxembourg', FR: 'France', GB: 'United Kingdom', BE: 'Belgium', DK: 'Denmark', IE: 'Ireland', FI: 'Finland', NO: 'Norway', SE: 'Sweden', US: 'United States', AU: 'Australia', BR: 'Brazil', TW: 'Taiwan', NZ: 'New Zealand' };
export const zonesOf = (country) => Object.keys(ZONES).filter((z) => ZONES[z].country === country && !ZONES[z].within);

// The last 48 hours, or the given period: { from, to } in milliseconds.
const spanOf = (period) => {
  if (period) return { since: period.from, until: period.to };
  const q = 15 * 60e3;
  return { since: Math.floor((Date.now() - 48 * HOUR) / q) * q, until: (Math.floor(Date.now() / q) + 1) * q };
};
// Sources may answer with a little more than was asked for.
function trim(out, { since, until }, period) {
  if (!period) return out;
  const cut = (t) => t.map((x, i) => i).filter((i) => { const ms = Date.parse(t[i]); return ms >= since && ms < until; });
  const g = cut(out.t), l = out.load && cut(out.load.t);
  return { ...out, t: g.map((i) => out.t[i]), series: Object.fromEntries(Object.entries(out.series).map(([f, v]) => [f, g.map((i) => v[i])])),
    load: out.load && { ...out.load, t: l.map((i) => out.load.t[i]), mw: l.map((i) => out.load.mw[i]) } };
}
// Totals per day in MWh, straight from EIA, for longer periods. Only the US has them.
export async function getDaily(zone, env, { from, to }) {
  const z = ZONES[zone];
  if (!z?.daily) throw Object.assign(new Error('Daily totals are only there for the US regions'), { status: 404 });
  if (!env?.EIA_KEY) throw Object.assign(new Error('EIA API key not set yet'), { status: 503 });
  const ask = async (path, more) => {
    const q = new URLSearchParams({ api_key: env.EIA_KEY, frequency: 'daily', 'data[0]': 'value', 'facets[respondent][]': z.arg, 'facets[timezone][]': z.daily,
      start: iso(from).slice(0, 10), end: iso(to - HOUR).slice(0, 10), 'sort[0][column]': 'period', 'sort[0][direction]': 'asc', length: '5000', ...more });
    return (await getJson(`https://api.eia.gov/v2/electricity/rto/${path}/data/?${q}`)).response.data;
  };
  const [gen, load] = await Promise.all([ask('daily-fuel-type-data'), ask('daily-region-data', { 'facets[type][]': 'D' })]);
  const out = build(gen.map((r) => [Date.parse(r.period), EIA[r.fueltype] || 'other', Number(r.value)]), {
    unit: 'MWh', resolution: 'P1D', source: { name: 'U.S. EIA Hourly Electric Grid Monitor (EIA-930)', url: 'https://www.eia.gov/electricity/gridmonitor/', licence: 'Public domain', credit: 'U.S. Energy Information Administration' },
    note: `Totals per calendar day, ${z.daily} time.`, load: { rows: load.map((r) => [Date.parse(r.period), Number(r.value)]), resolution: 'P1D', note: 'Demand.' },
  });
  const day = (t) => t.map((x) => x.slice(0, 10)), { mw, ...rest } = out.load;
  return { zone, country: z.country, name: z.name, ...out, t: day(out.t), load: { ...rest, t: day(out.load.t), mwh: mw } };
}
// The day-ahead forecast of the load: over the period asked for, or up to its end (tomorrow) for the live view.
const ahead = (zs, env, period, { since, until }) => loadForecast(zs, { since, until: period ? until : until + 72 * HOUR }, env).catch(() => null);
// metered: without ENTSO-E's newest hours, for countries whose operator has newer figures for the whole.
export async function getPower(zone, env, period, span = spanOf(period), metered = false) {
  const z = ZONES[zone];
  if (!z) throw Object.assign(new Error('No live power data for this zone yet'), { status: 404 });
  const [own, forecast] = await Promise.all([z.fn(span, env, z.arg), metered ? null : ahead([zone], env, period, span)]), out = trim(z.newest && !metered ? await withNewest(own, zone, span, env) : own, span, period);
  return { zone, country: z.country, name: z.name, ...out, ...(forecast && { load_forecast: forecast }), fuels: Object.fromEntries(Object.keys(out.series).map((f) => [f, FUELS[f]])), fetched: iso(Date.now()) };
}

/* ---------------- Country total: the sum of a country's own zones ---------------- */
const STEP = { PT3M: 3 * 60e3, PT5M: 5 * 60e3, PT10M: 10 * 60e3, PT15M: 15 * 60e3, PT30M: 30 * 60e3, PT1H: HOUR };
const coarsest = (rs) => rs.reduce((a, b) => (STEP[b] > STEP[a] ? b : a));
// Average one series onto a coarser time step (unchanged when the step is the same).
function onStep(t, vals, step) {
  const s = new Map();
  t.forEach((ts, i) => {
    const v = vals[i]; if (v === null || v === undefined) return;
    const k = Math.floor(Date.parse(ts) / step) * step;
    const o = s.get(k) || [0, 0]; o[0] += v; o[1] += 1; s.set(k, o);
  });
  return new Map([...s].map(([k, [a, n]]) => [k, a / n]));
}
// Add the zones up at time steps that every zone has; a fuel a zone doesn't have counts as zero there.
function sumZones(parts, res) {
  const step = STEP[res];
  const per = parts.map((p) => Object.fromEntries(Object.entries(p.series).map(([f, v]) => [f, onStep(p.t, v, step)])));
  // A zone's hours without a split, beside zones that have one, count as "All other sources".
  if (per.some((m) => !m.total)) for (const m of per) if (m.total && m.rest) {
    for (const [k, v] of m.total) if (Number.isFinite(v) && !Number.isFinite(m.rest.get(k))) for (const f in m) m[f].set(k, f === 'rest' ? v : 0);
    delete m.total;
  }
  const have = per.map((m) => { const s = new Set(); for (const b of Object.values(m)) for (const k of b.keys()) s.add(k); return s; });
  const T = [...have[0]].filter((k) => have.every((h) => h.has(k))).sort((a, b) => a - b);
  const fuels = Object.keys(FUELS).filter((f) => per.some((m) => m[f]));
  const series = {};
  for (const f of fuels) series[f] = T.map((k) => {
    let sum = 0;
    for (const m of per) { if (!m[f]) continue; const v = m[f].get(k); if (v === undefined) return null; sum += v; }
    return Math.round(sum * 10) / 10;
  });
  return { T, series };
}
export async function getCountry(country, env, period) {
  const [out, forecast] = await Promise.all([countryTotal(country, env, period), zonesOf(country).length > 1 ? ahead(zonesOf(country), env, period, spanOf(period)) : null]);
  return forecast ? { ...out, load_forecast: forecast } : out;
}
async function countryTotal(country, env, period) {
  const zs = zonesOf(country);
  if (!zs.length) throw Object.assign(new Error('No live power data for this country yet'), { status: 404 });
  if (APART.includes(country)) throw Object.assign(new Error(`There is no total for ${COUNTRY_NAMES[country]}: ask for one of its zones`), { status: 404 });
  if (zs.length === 1) return { ...(await getPower(zs[0], env, period)), zones: zs };
  const own = COUNTRY_TOTAL[country];
  if (own && !(own.recent && period && period.to < Date.now() - own.recent)) {
    const { fn, arg } = own;
    const span = spanOf(period), out = trim(await fn(span, env, own.zones ? () => addUp(country, zs, env, period, span) : arg), span, period);
    return { zone: null, country, name: COUNTRY_NAMES[country] || country, aggregated: true, zones: zs, ...out,
      fuels: Object.fromEntries(Object.keys(out.series).map((f) => [f, FUELS[f]])), fetched: iso(Date.now()) };
  }
  return addUp(country, zs, env, period, spanOf(period));
}
async function addUp(country, zs, env, period, span) {
  const parts = await Promise.all(zs.map((z) => getPower(z, env, period, span, true)));
  const res = coarsest(parts.map((p) => p.resolution));
  const { T, series } = sumZones(parts, res);
  let load = null;
  if (parts.every((p) => p.load)) {
    const lres = coarsest(parts.map((p) => p.load.resolution));
    const l = sumZones(parts.map((p) => ({ t: p.load.t, series: { other: p.load.mw } })), lres);
    load = { resolution: lres, note: `Sum of the zones' load. ${parts[0].load.note.replace(/ in [A-Z0-9-]+\.$/, '.')}`, t: l.T.map(iso), mw: l.series.other };
  }
  const srcs = [...new Map(parts.map((p) => [p.source.name, p.source])).values()];
  return {
    zone: null, country, name: COUNTRY_NAMES[country] || country, aggregated: true, zones: zs,
    unit: 'MW', resolution: res, t: T.map(iso), series, load,
    source: srcs.length === 1 ? srcs[0] : { name: srcs.map((x) => x.name).join(' + '), url: srcs[0].url, licence: srcs.map((x) => x.licence).join(' + '), credit: srcs.map((x) => x.credit).join(', ') },
    note: `Country total: ${zs.join(' + ')}, added at each ${{ PT3M: '3-minute', PT5M: '5-minute', PT15M: '15-minute', PT30M: '30-minute', PT1H: 'hourly' }[res] || res} step. ${parts[0].note}`,
    fuels: Object.fromEntries(Object.keys(series).map((f) => [f, FUELS[f]])), fetched: iso(Date.now()),
  };
}
