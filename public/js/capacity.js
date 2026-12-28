// Installed capacity of a country or zone, from the file that scripts/capacity.py makes. The page and the API (src/worker.js) both use this.
import { FUELS } from './fuels.js';

const NAMES = { ...FUELS, gas_or_oil: 'Gas or oil', coal_or_gas: 'Coal or gas', thermal: 'Coal, biomass, gas or oil', unsplit: 'Not split by fuel', peat: 'Peat', tidal: 'Tidal', total: 'Total' };
const LAST = ['other', 'rest', 'unsplit'];
export function capacityOf(file, id) {
  const p = file.places[id];
  if (!p) return null;
  const mw = Object.fromEntries(Object.entries(p.mw).sort(([a, x], [b, y]) => LAST.indexOf(a) - LAST.indexOf(b) || y - x)); // largest first, "other" last
  return { date: p.date, unit: 'MW', total: Math.round(Object.values(mw).reduce((a, b) => a + b, 0) * 10) / 10, mw, fuels: Object.fromEntries(Object.keys(mw).map((f) => [f, p.names?.[f] || NAMES[f] || f])),
    ...(p.note || mw.total ? { note: [mw.total && 'Not split by fuel', p.note].filter(Boolean).join('. ') } : {}), source: file.sources[p.source] };
}
