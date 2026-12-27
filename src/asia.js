// India: read straight from the government's own page when asked for. (Georgia is in europe.js, Bangladesh in sources.js.)

import { HOUR, iso, getJson, build } from './common.js';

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
