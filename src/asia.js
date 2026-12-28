// India, Mongolia and South Korea: read straight from the official page when asked for. Sri Lanka and Turkey are collected. (Georgia is in europe.js, Bangladesh in sources.js.)

import { HOUR, iso, getJson, getRaw, fetchOk, build } from './common.js';

const DAY = 24 * HOUR, NONE = 'No licence stated by the source';
// The calendar days, on a clock that is `ahead` of UTC, which the period touches.
export const daysOf = ({ since, until }, ahead) => {
  const out = [];
  for (let d = Math.floor((since + ahead) / DAY) * DAY; d < Math.min(until, Date.now()) + ahead; d += DAY) out.push(iso(d).slice(0, 10));
  return out;
};

/* ---------------- India: National Power Portal (Central Electricity Authority), a reading every two to four minutes, since September 2025 ---------------- */
// Thermal is coal and lignite: gas is given apart.
const NPP = { THERMAL: 'coal', GAS: 'gas', NUCLEAR: 'nuclear', HYDRO: 'hydro', WIND: 'wind', SOLAR: 'solar' };
const FIVE = 5 * 60e3;
export async function india({ since, until }) {
  const ask = (n, day) => getJson(`https://npp.gov.in/dashBoard/demandmet${n}chartdata?date=${day}`);
  const parts = await Promise.all(daysOf({ since, until }, 5.5 * HOUR).map((d) => Promise.all([ask(2, d), ask(1, d)])));
  const mean = new Map(); // the readings within each five minutes, averaged
  for (const r of parts.flat(2)) {
    const f = r.name_of_data === 'DEMAND MET' ? 'load' : NPP[r.name_of_data?.replace(' GENERATION', '')] || 'other';
    if (!(r.value_of_data >= 0) || !(r.updated_on >= since && r.updated_on < until)) continue;
    const k = `${Math.floor(r.updated_on / FIVE) * FIVE} ${f}`, x = mean.get(k) || [0, 0];
    mean.set(k, [x[0] + r.value_of_data, x[1] + 1]);
  }
  const all = [...mean].map(([k, [sum, n]]) => { const [ms, f] = k.split(' '); return [Number(ms), f, sum / n]; });
  return build(all.filter((r) => r[1] !== 'load'), {
    resolution: 'PT5M', source: { name: 'Central Electricity Authority (National Power Portal)', url: 'https://npp.gov.in/dashBoard/gc-map-dashboard-meritchart', licence: NONE, credit: 'Central Electricity Authority, Government of India' },
    note: 'All India. Coal includes lignite.', load: { rows: all.filter((r) => r[1] === 'load').map(([ms, , v]) => [ms, v]), resolution: 'PT5M', note: 'Demand met.' },
  });
}

/* ---------------- Mongolia: the energy ministry's dashboard, hourly, since January 2024 ---------------- */
// The page's data is one flat list, in which objects and lists name their contents by place.
function unflat(list) {
  const at = (i) => {
    const v = i < 0 ? null : list[i];
    if (Array.isArray(v)) return v.map(at);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [list[k.slice(1)], at(x)])) : v;
  };
  return at(0);
}
const deep = (o, k) => (o && typeof o === 'object' ? (k in o && !Array.isArray(o) ? o[k] : Object.values(o).reduce((a, v) => a ?? deep(v, k), undefined)) : undefined);
const MN = { thermal: 'lignite', wind: 'wind', solar: 'solar', hydro: 'hydro', battery: 'storage' };
export async function mn({ since, until }) {
  const rows = [], lrows = [];
  await Promise.all(daysOf({ since, until }, 8 * HOUR).map(async (d) => {
    const s = await getRaw(`https://dashboard.energy.mn/departments/dispatch/overview.data?date=${d}`, 'text');
    for (const h of deep(unflat(JSON.parse(s.split('\n')[0])), 'hours') || []) {
      const ms = Date.parse(`${d}T00:00Z`) + (h.hour - 8) * HOUR;
      if (!(h.total > 0) || !(h.byType.thermal > 0) || ms < since || ms >= until) continue; // hours to come, and gaps
      for (const [k, f] of Object.entries(MN)) rows.push([ms, f, f === 'storage' ? h.byType[k] : Math.max(0, h.byType[k])]);
      lrows.push([ms, h.total]);
    }
  }));
  return build(rows, {
    resolution: 'PT1H', source: { name: 'Ministry of Energy, Mongolia', url: 'https://dashboard.energy.mn/departments/dispatch/overview', licence: NONE, credit: 'Ministry of Energy, Mongolia' },
    note: 'Thermal plants, which burn mostly brown coal, are shown as lignite. Imports from Russia and China are not generation.', load: { rows: lrows, resolution: 'PT1H', note: 'Everything fed into the grid, imports included.' },
  });
}

/* ---------------- South Korea: Korea Power Exchange (EPSIS), load every 5 min, minutes behind, since 2018 ---------------- */
// Generation by fuel is only on the government's data portal, which needs a key. The page answers with one day at a time, newest first.
export async function kr({ since, until }) {
  const lrows = (await Promise.all(daysOf({ since, until }, 9 * HOUR).map(async (d) => {
    const day = d.replaceAll('-', ''), r = await fetchOk('https://epsis.kpx.or.kr/epsisnew/selectEkgeEpsMepRealGridAjax.ajax', { method: 'POST', body: `beginDate=${day}&endDate=${day}&editYn=N`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return [...(await r.text()).matchAll(/c2 = textFormmat\("([\d.]*)"[^]*?"year":"([\d-]+) ([\d:]+)"/g)].map(([, mw, on, at]) => [Date.parse(`${on}T${at}Z`) - 9 * HOUR, Number(mw)]);
  }))).flat().filter(([ms, mw]) => mw > 0 && ms >= since && ms < until);
  const out = build([], {
    resolution: 'PT5M', source: { name: 'Korea Power Exchange (EPSIS)', url: 'https://epsis.kpx.or.kr/epsisnew/selectEkgeEpsMepRealChart.do?menuId=030300', licence: NONE, credit: 'Korea Power Exchange (KPX)' },
    note: 'Load only: generation is not on this page.', load: { rows: lrows, resolution: 'PT5M', note: 'Current load of the Korean system.' },
  });
  return { ...out, t: out.load.t };
}

/* ---------------- Sri Lanka: the regulator PUCSL, 15 min per plant, about five days later, since 2019 ---------------- */
// Its server needs up to half a minute for a day, so the newest days are fetched ahead and kept.
const LK = Object.fromEntries(Object.entries({
  hydro: '3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 53 54 73 74 85', coal: '32 33 34', biomass: '51 77 78 90', wind: '61 70 71 76 106', storage: '107', solar: '48 50 68 75 79 80 81 89 92 93 99 100 105',
  oil: '1 26 28 29 31 35 36 37 38 39 40 41 42 43 44 45 47 56 57 58 59 60 62 65 66 67 86 94 95 96 97 101',
}).flatMap(([f, ids]) => ids.split(' ').map((i) => [i, f])));
async function lkDay(day) { // { ms: { fuel: MW } } of a UTC day
  const next = iso(Date.parse(day) + DAY).slice(0, 10), out = {};
  const { data } = await getJson(`https://gendata.pucsl.gov.lk/api/actual-system-dispatch?dateAggregation=15min&from=${day}&to=${next}`);
  for (const r of data) {
    const ms = Date.parse(r.reportTimestamp), f = LK[r.powerPlantId] || 'other';
    if (r.dispatchValueInMW === null || !r.reportTimestamp.startsWith(day)) continue;
    (out[ms] ||= {})[f] = Math.round(((out[ms][f] || 0) + (f === 'storage' ? r.dispatchValueInMW : Math.max(0, r.dispatchValueInMW))) * 10) / 10;
  }
  return Object.fromEntries(Object.entries(out).filter(([, o]) => o.hydro > 0 && o.coal !== undefined));
}
export async function collectLK(env, off = []) {
  if (off.includes('LK') || new Date().getUTCMinutes() >= 15) return; // once an hour, with two more tries: its server is slow
  const today = Math.floor(Date.now() / DAY) * DAY;
  for (let d = today - 8 * DAY; d < today; d += DAY) {
    const day = iso(d).slice(0, 10), n = Object.keys((await env.GT.get(`lk:${day}`, 'json')) || {}).length;
    if (n >= 96) continue;
    const got = await lkDay(day);
    if (Object.keys(got).length > n) await env.GT.put(`lk:${day}`, JSON.stringify(got));
    if (Object.keys(got).length < 96) return; // the later days are not out yet
  }
}
export async function lk({ since, until }, env) {
  if (!env?.GT) throw Object.assign(new Error('Data store not set up yet'), { status: 503 });
  const live = until > Date.now(), days = daysOf({ since: live ? since - 7 * DAY : since, until }, 0);
  const got = await Promise.all(days.map((d) => env.GT.get(`lk:${d}`, 'json')));
  if (!live) for (let i = 0; i < days.length; i += 2) { // older days straight from the source, two at a time
    await Promise.all([i, i + 1].map(async (k) => { if (days[k] && !got[k] && Date.parse(days[k]) < Date.now() - 8 * DAY) got[k] = await lkDay(days[k]); }));
  }
  const all = got.flatMap((x) => Object.entries(x || {})).map(([ms, o]) => [Number(ms), o]), from = live ? Math.min(since, Math.max(0, ...all.map(([ms]) => ms)) - 2 * DAY) : since;
  const keep = all.filter(([ms]) => ms > from - (live ? 0 : 1) && ms < until);
  return build(keep.flatMap(([ms, o]) => Object.entries(o).map(([f, v]) => [ms, f, v])), {
    resolution: 'PT15M', source: { name: 'Public Utilities Commission of Sri Lanka', url: 'https://gendata.pucsl.gov.lk/', licence: NONE, credit: 'Public Utilities Commission of Sri Lanka' },
    note: 'Published about five days later. Rooftop solar and part of the small hydro are estimates.',
    load: { rows: keep.map(([ms, o]) => [ms, Object.values(o).reduce((a, v) => a + v, 0)]), resolution: 'PT15M', note: 'Everything fed into the grid, less what batteries take up: the island has no cables to other countries.' },
  });
}

/* ---------------- Turkey: TEİAŞ, 15 min; its page shows today only. Collected by europe.js ---------------- */
const TR = { nukleer: 'nuclear', linyit: 'lignite', taskomur: 'coal', asfaltitkomur: 'coal', ithalkomur: 'coal', fueloil: 'oil', motorin: 'oil', nafta: 'oil', lpg: 'gas', dogalgaz: 'gas', lng: 'gas',
  atikisi: 'other', jeotermal: 'geothermal', biyokutle: 'biomass', barajli: 'hydro', akarsu: 'hydro', ruzgar: 'wind', gunes: 'solar' };
export async function tr() {
  const page = await getRaw('https://ytbsbilgi.teias.gov.tr/ytbsbilgi/frm_istatistikler.jsf', 'text'), out = {};
  const list = (k) => JSON.parse(page.match(new RegExp(`${k}\\s*=\\s*(\\[.*?\\]);`, 's'))[1]);
  const lists = [list('gunlukUretimEgrisiData'), list('gunlukYukEgrisiData')], newest = lists[0].findLast((r) => r.toplam > 0)?.zaman; // still coming in, so far too low
  const start = (s) => { const [d, t] = s.split(' '), [h, m] = t.split(':').map(Number); return Date.parse(`${d}T00:00Z`) + (h - 3) * HOUR + (m - 15) * 60e3; }; // each quarter is named by its end
  for (const { zaman, toplam, ...v } of lists[0]) {
    if (!(toplam > 0) || (zaman === newest && !zaman.endsWith('24:00'))) continue; // still to come
    const o = (out[start(zaman)] = {});
    for (const [k, x] of Object.entries(v)) { const f = TR[k] || 'other'; if (f !== 'nuclear' || x > 0) o[f] = (o[f] || 0) + Math.max(0, x); }
  }
  for (const { zaman, deger } of lists[1]) if (deger > 0 && out[start(zaman)]) out[start(zaman)].load = deger;
  return out;
}

/* ---------------- Thailand: EGAT's system operator, one reading a minute, averaged per five, since August 2024 ---------------- */
export async function th({ since, until }) {
  const ahead = 7 * HOUR, mean = new Map();
  for (const { d, list } of await Promise.all(daysOf({ since, until }, ahead).map(async (d) => ({ d, ...(await getJson(`https://www.sothailand.com/sysgen/api/hist/actual?timestamp=${d.split('-').reverse().join('-')}`)) })))) {
    for (const [s, mw] of list || []) {
      const ms = Math.floor((Date.parse(`${d}T00:00Z`) - ahead + s * 1000) / FIVE) * FIVE, x = mean.get(ms) || [0, 0];
      if (mw > 0 && ms >= since && ms < until) mean.set(ms, [x[0] + mw, x[1] + 1]);
    }
  }
  return build([...mean].map(([ms, [sum, n]]) => [ms, 'total', sum / n]), {
    resolution: 'PT5M', source: { name: 'EGAT (System Operator)', url: 'https://www.sothailand.com/sysgen/egat/', licence: NONE, credit: 'Electricity Generating Authority of Thailand (EGAT)' },
    note: "EGAT's system generation, which it does not split by source here.",
  });
}
