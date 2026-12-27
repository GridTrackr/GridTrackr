// Live figures from operators whose finished figures come a day or more later: Statnett (Sweden and Norway), ONS (Brazil) and
// Transpower (New Zealand). They only show the present moment, so the Worker keeps it every ten minutes, one entry per UTC day: live:2026-12-27 = { SE: { ms: { fuel: MW, load: MW } } }.
import { HOUR, iso, getJson, getRaw, localMs } from './common.js';

const DAY = 24 * HOUR;
const READ = {
  // Statnett shows the Nordic and Baltic countries side by side, each figure with its own time: a quarter of an hour.
  async nordic() {
    const d = await getJson('https://driftsdata.statnett.no/restapi/ProductionConsumption/GetLatestDetailedOverview'), out = {};
    // What Sweden and Norway leave unspecified is mostly small heat and power plants and solar; Sweden's own thermal figure is next to nothing.
    const F = { NuclearData: 'nuclear', HydroData: 'hydro', WindData: 'wind_onshore', ThermalData: 'thermal', NotSpecifiedData: 'other', ConsumptionData: 'load' };
    for (const id of ['SE', 'NO']) {
      const k = d.Headers.findIndex((h) => h.value === id);
      if (k < 0) throw new Error(`Statnett no longer shows ${id}`);
      for (const [key, f] of Object.entries(F)) {
        const { value, measuredAt } = d[key][k], v = Number(value.replace(/\s/g, '').replace('−', '-')), ms = Date.parse(measuredAt);
        if (id === 'NO' && f === 'load') continue; // comes by the hour, see statnett() in europe.js
        if (!/\d/.test(value) || Number.isNaN(v) || !(ms > Date.now() - DAY)) continue;
        const o = ((out[id] ||= {})[ms] ||= {}), name = id === 'SE' && f === 'thermal' ? 'other' : f;
        o[name] = (o[name] || 0) + v;
      }
    }
    return out;
  },
  // Thermal includes nuclear and solar includes roofs, as in ONS's hourly file. Itaipu is the plant shared with Paraguay.
  async brazil() {
    const d = await getJson('https://integra.ons.org.br/api/energiaagora/GetBalancoEnergetico/null'), ms = Math.floor(Date.parse(d.Data) / 600e3) * 600e3;
    const out = Object.fromEntries(Object.entries({ 'BR-SE': 'sudesteECentroOeste', 'BR-S': 'sul', 'BR-NE': 'nordeste', 'BR-N': 'norte' }).map(([id, name]) => {
      const { geracao: g, cargaVerificada: load } = d[name], sum = (...k) => k.reduce((a, x) => a + Math.max(0, g[x] || 0), 0);
      if (!(g.total > 0 && load > 0)) throw new Error(`ONS sent no figures for ${id}`);
      return [id, { [ms]: { hydro: sum('hidraulica', 'itaipu50HzBrasil', 'itaipu60Hz'), thermal: sum('termica', 'nuclear'), wind: sum('eolica'), solar: sum('solar', 'mmgd'), load } }];
    }));
    const all = Object.values(out).map((x) => x[ms]);
    out.BR = { [ms]: Object.fromEntries(Object.keys(all[0]).map((k) => [k, all.reduce((a, o) => a + o[k], 0)])) };
    return out;
  },
  // The table on Transpower's page for the whole country, on New Zealand's clock. Co-generation burns gas and wood at factories.
  async newZealand() {
    const page = await getRaw('https://www.transpower.co.nz/system-operator/live-system-and-market-data/consolidated-live-data', 'text');
    const [, d, mon, y, h, mi] = page.match(/pgen-date">\(as at\) (\d+) (\w{3})\w* (\d{4}) (\d+):(\d+)/), o = {};
    const F = { battery: 'storage', cogen: 'other', coal: 'coal', gas: 'gas', geothermal: 'geothermal', hydro: 'hydro', dieseloil: 'oil', solar: 'solar', wind: 'wind' };
    for (const [, name, v] of page.matchAll(/id="newzealand(\w+)"[^]*?class="generation">([-\d.,]+)</g)) if (F[name]) o[F[name]] = Number(v.replace(/,/g, ''));
    if (!(o.hydro > 0)) throw new Error('Transpower sent no figures');
    return { NZ: { [localMs('Pacific/Auckland', Number(y), 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(mon) / 3 + 1, Number(d), Number(h), Number(mi))]: o } };
  },
};
const FULL = { NZ: 9, SE: 5, NO: 4, BR: 5, 'BR-SE': 5, 'BR-S': 5, 'BR-NE': 5, 'BR-N': 5 }; // figures in a finished reading

export async function collectLive(env) {
  if (new Date().getUTCMinutes() % 10 >= 5) return; // every other run
  const days = {};
  await Promise.all(Object.entries(READ).map(async ([name, read]) => {
    try {
      for (const [id, times] of Object.entries(await read())) for (const [ms, o] of Object.entries(times)) {
        if (ms > Date.now() + HOUR) throw new Error('sent a time in the future');
        ((days[iso(Number(ms)).slice(0, 10)] ||= {})[id] ||= {})[ms] = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
      }
    } catch (e) { console.error('collectLive', name, e.message); } // one operator being down must not stop the other
  }));
  for (const [day, got] of Object.entries(days)) {
    const old = (await env.GT.get(`live:${day}`, 'json')) || {}, before = JSON.stringify(old);
    for (const [id, times] of Object.entries(got)) for (const [ms, o] of Object.entries(times)) (old[id] ||= {})[ms] = { ...old[id][ms], ...o };
    if (JSON.stringify(old) !== before) await env.GT.put(`live:${day}`, JSON.stringify(old));
  }
}

// The kept readings of one place in order of time: [ms, { fuel: MW, load: MW }]. Only for the last days; after that the finished figures are out.
export const LIVE_FOR = 4 * DAY;
export async function liveOf(id, { since, until }, env) {
  const from = Math.max(since, Date.now() - LIVE_FOR), keys = [];
  if (!env?.GT) return [];
  for (let d = Math.floor(from / DAY) * DAY; d < Math.min(until, Date.now() + HOUR); d += DAY) keys.push(env.GT.get(`live:${iso(d).slice(0, 10)}`, 'json'));
  return (await Promise.all(keys)).flatMap((day) => Object.entries(day?.[id] || {})).map(([k, o]) => [Number(k), o])
    .filter(([ms, o]) => ms >= from && ms < until && Object.keys(o).length >= FULL[id]).sort((a, b) => a[0] - b[0]);
}
// Averages per hour. The newest hour counts once it is over: when a reading from its last quarter, or a later one, is there.
export function perHour(list) {
  const sums = new Map(), newest = list.at(-1)?.[0] || 0;
  for (const [ms, o] of list) {
    const h = Math.floor(ms / HOUR) * HOUR, s = sums.get(h) || sums.set(h, { n: 0, o: {} }).get(h);
    s.n++;
    for (const [k, v] of Object.entries(o)) s.o[k] = (s.o[k] || 0) + v;
  }
  return [...sums].filter(([h]) => newest >= h + 45 * 60e3).map(([h, { n, o }]) => [h, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v / n]))]);
}
