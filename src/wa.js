// Western Australia (WEM, the south-west grid): 5-minute output of every plant, from AEMO's public WA files.
// AEMO writes one large file (23 MB) per dispatch run; the plants' measured output is in its first 110 KB, so only that part is read.
// The metered day (Perth 08:00 to 08:00) follows around noon and replaces those readings.
// Rooftop solar is estimated about four days later, so it is only in the daily history (scripts/history.py), not here.
import { HOUR, getRaw } from './common.js';
import { unzipText } from './aemo.js';

const WA = 'https://data.wa.aemo.com.au/public/market-data/wemde', RUNS = `${WA}/dispatchSolution/dispatchData/current/`, SCADA = `${WA}/facilityScada/`;
const KEEP = 49 * HOUR;

// The fuel of a plant, from its code; the same rules are in scripts/history.py. Loads and demand response give none.
export function waFuel(code) {
  if (/_WF\d*$|_WWF$/.test(code)) return 'wind';
  if (/_PV\d*$/.test(code)) return 'solar';
  if (/_ESR\d*$|_BESS\d*$/.test(code)) return 'storage';
  if (/^(BW\d|COLLIE_G|MUJA_G)/.test(code)) return 'coal';
  if (/^(ATLAS|BIOGAS|GOSNELLS|HENDERSON|RED_HILL|ROCKINGHAM|SOUTH_CARDUP|TAMALA_PARK|CANNING_MELVILLE|KALAMUNDA_LFG)/.test(code)) return 'biomass'; // landfill gas
  if (/^(TESLA|NAMKKN|WEST_KALGOORLIE|KALAMUNDA)/.test(code)) return 'oil'; // diesel
  if (/WALPOLE/.test(code)) return 'pumped_storage';
  if (/_WTE_/.test(code)) return 'other'; // waste
  if (/^(ALCOA_WGP|ALINTA_(PNJ|WGP)|ARROWSMITH|COCKBURN|KEMERTON|KWINANA_G|MUNGARRA|NEWGEN|PERTHENERGY|PINJAR|PPP_KCP|PRK_AG|STHRNCRS_EG|SWCJV|TIWEST)/.test(code)) return 'gas';
  return /_IL\d*$|_DSP_|_LD_|_IPT_|_INML/.test(code) ? null : 'other';
}
const perth = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)) - 8 * HOUR;
function byFuel(pairs) {
  const o = {};
  for (const [code, mw] of pairs) { const f = waFuel(code); if (f) o[f] = (o[f] || 0) + mw; }
  return Object.fromEntries(Object.entries(o).map(([f, v]) => [f, Math.round(v * 10) / 10]));
}
// Output at the start of a dispatch run: { fuel: MW }.
async function run(name) {
  const text = await getRaw(RUNS + name, 'text', 'bytes=0-139999');
  const a = text.indexOf('"facilityScheduleDetails":['), e = text.indexOf(']', a);
  if (a < 0 || e < 0) throw new Error(`${name} has another shape than expected`);
  const plants = JSON.parse(text.slice(text.indexOf('[', a), e + 1)).filter((p) => p.initialMw !== null);
  if (plants.length < 50) throw new Error(`${name} lists only ${plants.length} plants`);
  return byFuel(plants.map((p) => [p.facilityCode, p.initialMw]));
}
// A metered day: { ms: { fuel: MW } }. The file gives MWh per 5 minutes.
function metered(text) {
  const at = {};
  for (const r of JSON.parse(text.replace(/^\uFEFF/, '')).data.facilityScadaDispatchIntervals) (at[r.dispatchInterval] ||= []).push([r.code, r.quantity * 12]);
  return Object.fromEntries(Object.entries(at).filter(([, v]) => v.length >= 50).map(([t, v]) => [Date.parse(t), byFuel(v)]));
}

// Adds what is missing to the store, at most `max` runs a time. state: { iv: { [ms]: { fuel: MW } }, day: name of the last metered file }
export async function collect(state, max = 8) {
  state = state?.iv ? state : { iv: {} };
  const now = Date.now(), first = !state.day;
  let added = 0;
  const [day] = [...(await getRaw(`${SCADA}current/`, 'text')).matchAll(/>(SCADA_\d{4}-\d\d-\d\d\.json)</g)].map((m) => m[1]).sort().reverse();
  if (day && day !== state.day) {
    const days = [getRaw(`${SCADA}current/${day}`, 'text')];
    if (first) { // two days back from now needs the day before as well
      const before = new Date(Date.parse(day.slice(6, 16)) - 24 * HOUR).toISOString().slice(0, 10).replace(/-/g, '');
      days.push(getRaw(`${SCADA}previous/FacilityScada_${before}.zip`).then(unzipText).catch(() => null));
    }
    for (const text of await Promise.all(days)) if (text) Object.assign(state.iv, metered(text));
    state.day = day; added++;
  }
  const files = [...new Set([...(await getRaw(RUNS, 'text')).matchAll(/ReferenceDispatchSolution_(\d{12})\.json/g)].map((m) => m[0]))].sort().reverse();
  const todo = files.filter((f) => { const ms = perth(f.slice(26, 38)); return now - ms < KEEP && !state.iv[ms]; }).slice(0, max);
  await Promise.all(todo.map(async (f) => {
    try { state.iv[perth(f.slice(26, 38))] = await run(f); added++; } catch (e) { console.error('wa', e.message); } // tried again next run
  }));
  for (const k of Object.keys(state.iv)) if (now - +k > KEEP) delete state.iv[k];
  return { state, added };
}
