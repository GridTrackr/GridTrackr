// India and Bangladesh: read straight from the operators' own pages when asked for. (Georgia's readings are stored: see europe.js.)

import { HOUR, iso, getJson, getRaw, build } from './common.js';

const DAY = 24 * HOUR, NONE = 'No licence stated by the source';
// The calendar days, on a clock that is `ahead` of UTC, which the period touches.
const daysOf = ({ since, until }, ahead) => {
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

/* ---------------- Bangladesh: Power Grid Bangladesh, hourly, since April 2015 ---------------- */
// One page per day, newest hour first: date, time, total, then each source, then what comes in from India (three lines) and Nepal.
const PGB = ['gas', 'oil', 'coal', 'hydro', 'solar', 'wind', 'nuclear', null, null, null, null];
export async function bangladesh({ since, until }) {
  const pages = await Promise.all(daysOf({ since, until }, 6 * HOUR).map((d) => getRaw(`https://erp.powergrid.gov.bd/w/generations/view_generations?search=${d.split('-').reverse().join('-')}`, 'text')));
  const rows = [], lrows = [];
  for (const [, tr] of pages.join('').replace(/<!--.*?-->/gs, '').matchAll(/<tr>(.*?)<\/tr>/gs)) {
    const c = [...tr.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((x) => x[1].trim());
    const t = c.length >= 14 && `${c[0]} ${c[1]}`.match(/^(\d\d)-(\d\d)-(\d{4}) (\d\d):00/); // the half hour of the evening peak is left out
    if (!t) continue;
    const ms = Date.UTC(t[3], t[2] - 1, t[1], t[4]) - 6 * HOUR, v = c.slice(2, 14).map((x) => Number(x) || 0);
    if (!v[0] || Math.abs(v[0] - v.slice(1).reduce((a, b) => a + b, 0)) > 0.15 * v[0]) continue; // typed in by hand: a slip shows when the parts and the total are far apart
    PGB.forEach((f, i) => f && rows.push([ms, f, v[i + 1]]));
    lrows.push([ms, v[0]]);
  }
  return build(rows, {
    resolution: 'PT1H', source: { name: 'Power Grid Bangladesh', url: 'https://erp.powergrid.gov.bd/w/generations/view_generations', licence: NONE, credit: 'Power Grid Bangladesh PLC' },
    note: 'Reading on the hour. Imports from India and Nepal are not generation.', load: { rows: lrows, resolution: 'PT1H', note: 'Everything supplied, imports from India and Nepal included.' },
  });
}
