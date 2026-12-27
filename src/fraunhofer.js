// Energy-Charts (Fraunhofer ISE): generation by fuel and load as each grid operator reports them to ENTSO-E, one to three hours behind.
// Every answer carries its own licence (CC BY 4.0). At most two questions a minute, so the Worker asks for the newest hours in turn,
// every 10 minutes, and keeps them in one KV entry; older periods are asked for when someone needs them.
import { HOUR, getJson, build, iso } from './common.js';

const FUEL = { Nuclear: 'nuclear', 'Fossil brown coal / lignite': 'lignite', 'Fossil hard coal': 'coal', 'Fossil coal-derived gas': 'gas', 'Fossil gas': 'gas', 'Fossil oil': 'oil', 'Fossil oil shale': 'oil_shale',
  Biomass: 'biomass', 'Hydro Run-of-River': 'hydro', 'Hydro water reservoir': 'hydro', 'Hydro pumped storage': 'pumped_storage', 'Wind onshore': 'wind_onshore', 'Wind offshore': 'wind_offshore', Solar: 'solar',
  Geothermal: 'geothermal', Battery: 'storage', Waste: 'waste', Others: 'other', 'Other renewables': 'other', Load: 'load' };
export const EC = ['AT', 'CH', 'EE', 'GR', 'HR', 'IT', 'LV', 'MD', 'ME', 'MK', 'PT', 'RS', 'SK', 'XK'];

const ask = async (id, since, until) => {
  const d = await getJson(`https://api.energy-charts.info/public_power?country=${id.toLowerCase()}&start=${since / 1000}&end=${until / 1000}`), s = {};
  for (const { name, data } of d.production_types) if (FUEL[name]) { const f = FUEL[name], old = s[f]; s[f] = data.map((v, i) => (v === null ? old?.[i] ?? null : Math.round(((old?.[i] || 0) + Math.max(0, v)) * 10) / 10)); }
  return { t: d.unix_seconds, s };
};
export async function collectEC(env, off = []) {
  const now = new Date();
  if (now.getUTCMinutes() % 10 < 5) return; // the run in between belongs to collectEU
  const list = EC.filter((id) => !off.includes(id)), half = Math.ceil(list.length / 2), turn = Math.floor(now.getUTCMinutes() / 10) % 2, got = {};
  for (const [i, id] of list.slice(turn * half, (turn + 1) * half).entries()) {
    if (i > 2) await new Promise((r) => setTimeout(r, 31e3)); // three at once are allowed, then two a minute
    try { got[id] = await ask(id, Math.floor(now / HOUR) * HOUR - 60 * HOUR, Math.floor(now / HOUR) * HOUR + HOUR); } catch (e) {
      if (!/answered 404/.test(e.message)) console.error('collectEC', id, e.message); // 404: this operator is days behind
      if (e.wait > 60) break; // the others get their turn in 20 minutes
      if (e.wait) await new Promise((r) => setTimeout(r, e.wait * 1e3));
    }
  }
  if (!Object.keys(got).length) return;
  const old = (await env.GT.get('ec', 'json')) || {}, all = { ...old, ...got };
  if (JSON.stringify(all) !== JSON.stringify(old)) await env.GT.put('ec', JSON.stringify(all));
}
export async function ec({ since, until }, env, id) {
  const kept = (await env?.GT?.get('ec', 'json'))?.[id];
  const { t, s } = kept && kept.t[0] * 1000 <= since ? kept : await ask(id, Math.floor(since / HOUR) * HOUR, Math.min(until, Math.floor(Date.now() / HOUR) * HOUR + HOUR));
  const { load = [], ...fuels } = s, inside = (ms) => ms >= since && ms < until, resolution = { 900: 'PT15M', 1800: 'PT30M' }[Math.min(...t.slice(1).map((x, i) => x - t[i]))] || 'PT1H';
  return build(Object.entries(fuels).flatMap(([f, v]) => v.map((mw, i) => [t[i] * 1000, f, mw])).filter(([ms]) => inside(ms)), {
    resolution, source: { name: 'Energy-Charts (Fraunhofer ISE)', url: 'https://www.energy-charts.info/', licence: 'CC BY 4.0', credit: 'energy-charts.info' },
    note: 'As the grid operator reports it to ENTSO-E, one to three hours later.', load: { rows: load.map((mw, i) => [t[i] * 1000, mw]).filter(([ms, mw]) => mw > 0 && inside(ms)), resolution, note: 'Total load.' },
  });
}
