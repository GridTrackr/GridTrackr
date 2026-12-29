// Fuels, and the two steps between what operators publish and what we show: sharing out mixed figures over their fuels, and adding up days.
// The page and the API (src/worker.js) both use this file, so what the map shows is what the API returns.
export const FUELS = {
  nuclear: 'Nuclear', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil', thermal: 'Mixed fuels', biomass: 'Biomass', hydro: 'Hydro',
  pumped_storage: 'Pumped storage', wind_onshore: 'Wind onshore', wind_offshore: 'Wind offshore', wind: 'Wind', solar: 'Solar', geothermal: 'Geothermal',
  storage: 'Batteries', waste: 'Waste', oil_shale: 'Oil shale', renewable: 'Renewables', other: 'Other', rest: 'All other sources', total: 'All sources together',
};
// Where the operator gives one figure for everything it burns and no official split exists: what is in it.
const LUMPED = { CN: 'Coal, gas and other', JP: 'Gas, coal and oil', AX: 'Fossil fuels', MK: 'Lignite and oil' };
// Where everything it burns is one fuel, by its own reports: Bolivia's operator had no diesel in 2026, Nicaragua's yearbook has fuel oil and diesel, ICE's plan, Barbados' ministry and Kenya's Economic Survey only plants on oil. Bhutan has hydropower and one small solar plant (0.3% on a winter morning).
const SOLE = { BO: 'gas', CR: 'oil', NI: 'oil', BB: 'oil', 'CA-PE': 'oil', KE: 'oil', BT: 'hydro' };
export function sole(d, id) {
  const f = SOLE[id], lump = f === 'hydro' ? 'total' : 'thermal', { [lump]: v, ...rest } = d.series || {};
  return f && v && !rest[f] ? { ...d, series: { ...rest, [f]: v } } : d;
}
// Italy's load has the power that producers use on site in it, which Terna also gives on its own ("other" in generation): the load without it, for the same times.
export function apart(d, id) {
  if (id !== 'IT' || !d.load?.mw || !d.series?.other || d.load.mw_without_own_use) return d;
  const own = new Map(d.t.map((t, i) => [t, d.series.other[i]]));
  return { ...d, load: { ...d.load, mw_without_own_use: d.load.mw.map((v, i) => { const x = own.get(d.load.t[i]); return v == null || x == null ? null : Math.round((v - x) * 10) / 10; }) } };
}
// Eurostat counts gas made from coal, at steelworks and coke ovens, with coal. Austria and Slovakia have no coal-fired power stations left.
const COAL = { AL: 'Coal', ES: 'Coal', MD: 'Coal', MK: 'Coal', MT: 'Coal', PT: 'Coal', SK: 'Coal and coal gas' };
// What "other" is where the source says so.
const REST = { ES: 'Cogeneration and waste', CH: 'Waste, gas and biomass' };
// est: from yearly or monthly statistics, which count hard coal and lignite together. In China those name coal and biomass, and this is what is left.
export const nameFuel = (id, f, est) => (f === 'coal' && COAL[id] ? COAL[id] : f === 'other' && REST[id] ? REST[id] : f === 'renewable' && id === 'XK' ? 'Wind and solar' : f === 'thermal' ? (est && id === 'CN' ? 'Gas, oil and waste heat' : LUMPED[id]) || 'Mixed fuels' : est && f === 'coal' && id !== 'DE' ? 'Coal' : FUELS[f] || f);

const CC = { licence: 'CC BY 4.0', terms: 'https://creativecommons.org/licenses/by/4.0/' };
const EUROSTAT = { name: 'Eurostat', url: 'https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_pem', ...CC }, YEARS = { ...EUROSTAT, url: 'https://ec.europa.eu/eurostat/databrowser/view/nrg_ind_pehcf' };
// Where the shares come from; everywhere else Eurostat, by month or by year. Those from KZ on are in scripts/shares.json, by hand.
const SHARES = { EE: [EUROSTAT, YEARS], BR: [{ name: 'ONS', url: 'https://dados.ons.org.br/dataset/geracao-usina-2', ...CC }],
  CN: [{ name: 'China Electricity Council (yearly shares)', url: 'https://www.cctd.com.cn/show-19-253824-1.html' }, { name: 'National Energy Administration', url: 'https://www.nea.gov.cn/20260212/742b8c6a078347b0b39de676c05c5d58/c.html' }],
  KZ: [{ name: 'Samruk-Energy', url: 'https://samruk-energy.kz/ru/press-center/analytical-review' }, { name: 'Ministry of Energy, Kazakhstan', url: 'https://www.gov.kz/memleket/entities/energo/press/news/details/1240435?lang=ru' }],
  NA: [{ name: 'Electricity Control Board, Namibia', url: 'https://www.ecb.org.na/namibia-energy-profile-2/' }], TJ: [{ name: 'Ministry of Energy and Water Resources, Tajikistan', url: 'https://www.mewr.tj/?page_id=2885' }],
  JP: [{ name: 'OCCTO, supply plans', url: 'https://www.occto.or.jp/assets/houkokusho/2026/2026_nenjihoukokusho/kyoukyuu_keikaku_torimatome_2026_data.xlsx', licence: 'Free use with the source named', terms: 'https://www.occto.or.jp/chosakuken.html' }],
  EG: [{ name: 'EEHC', url: 'https://www.eehc.gov.eg/CMSEehc/en/company-info/annual-report-2024-2025/' }, { name: 'EgyptERA', url: 'https://egyptera.org/ar/ElectricityObservatory.aspx' }],
  ZA: [{ name: 'Eskom', url: 'https://www.eskom.co.za/wp-content/uploads/2026/09/Eskom-performance-report-2026.pdf' }],
  OM: [{ name: 'Nama PWP', url: 'https://www.omanpwp.om/storage/files/1/annual-report/6a3b71d52252a.pdf' }, { name: 'NCSI', url: 'https://www.ncsi.gov.om/publications', licence: 'Open Government Licence Oman', terms: 'https://www.ncsi.gov.om/assets/docs/gov_license.pdf' }],
  GH: [{ name: 'Energy Commission of Ghana, Energy Statistics', url: 'https://www.energycom.gov.gh/index.php/planning/energy-statistics?download=855:2026-energy-statistics' }],
  MY: [{ name: 'Energy Commission, Malaysia', url: 'https://myenergystats.st.gov.my/documents/d/guest/energy-balance-table-2024-provisional' }] };
// Operators that give much of their generation as one figure: it is shared out over its fuels in the proportions the EU's statistics have for the country,
// month by month ({ fuel: name there }; China's from its electricity council, year by year), or those of the latest twelve months (or year) where a month is not out yet.
const ALL6 = { gas: 'gas', coal: 'coal', oil: 'oil', biomass: 'biomass', waste: 'waste', hydro: 'hydro' };
const FIVE = { coal: 'coal', gas: 'gas', oil: 'oil', biomass: 'biomass', waste: 'waste' };
const same = (...f) => Object.fromEntries(f.map((x) => [x, x]));
const LUMP = { ...Object.fromEntries(['BG', 'DK', 'FI', 'IT', 'LT', 'SE', 'SI'].map((c) => [c, { thermal: FIVE }])),
  CZ: { thermal: { coal: 'coal', oil: 'oil', biomass: 'biomass', waste: 'waste' } }, CY: { thermal: { oil: 'oil', gas: 'gas' } }, LV: { thermal: { gas: 'gas' } }, // Czech gas has its own figure; Latvia's thermal plants burn gas
  BR: { thermal: { ...FIVE, nuclear: 'nuclear', other: 'other' } }, NO: { thermal: { ...FIVE, other: 'other', yearly: true } },
  IE: { rest: ALL6 }, HR: { rest: ALL6 }, BA: { total: { lignite: 'coal', hydro: 'hydro', wind: 'wind', solar: 'solar', biomass: 'biomass' } },
  CN: { thermal: { coal: 'coal', biomass: 'biomass', thermal: 'rest', yearly: true } },
  JP: { thermal: same('coal', 'gas', 'oil') }, TJ: { thermal: same('coal', 'gas', 'oil') }, GH: { thermal: { ...same('gas', 'oil'), yearly: true } },
  KZ: { total: same('coal', 'gas', 'hydro', 'wind', 'solar', 'biomass') }, EG: { total: same('gas', 'oil', 'hydro', 'wind', 'solar') },
  ZA: { total: same('coal', 'nuclear', 'oil', 'wind', 'solar', 'hydro', 'pumped_storage', 'other') },
  MY: { total: { ...same('coal', 'gas', 'oil', 'hydro', 'solar', 'biomass'), yearly: true } }, OM: { total: { ...same('gas', 'oil', 'solar', 'wind'), yearly: true } },
  NA: { total: { ...same('hydro', 'solar', 'wind', 'coal', 'oil'), strict: true }, other: { solar: 'their_solar', wind: 'their_wind', strict: true } }, // its rivers change too much to take one month's shares for another
  EE: { rest: same('oil_shale', 'biomass', 'waste', 'gas', 'oil', 'hydro') } }; // the statistics' months have all fossil fuels together: shared out by the year's (scripts/fuels.py)
// yearly: the shares are per year. strict: only the months that have shares of their own are split.
// known: public/data/fuels.json. month: what names the month of one of d.t, such as 2026-12.
// The answer has est, the fuels that come from this; est_sources, where the shares are from; measured, the figures as published of every fuel this changed;
// and est_method, all it takes to work the estimates out again: for each published figure the fuels in it, and per month (or year) the statistics' GWh whose proportions are used.
export const mixed = (d, id) => Object.keys(LUMP[id] || {}).some((f) => d.series[f]);
export function spread(d, id, known, month) {
  const series = { ...d.series }, est = new Set(), measured = {}, methods = [], before = d.est || []; // before: what the reader itself had to estimate
  for (const [lump, { yearly, strict, ...names }] of Object.entries(LUMP[id] || {}).filter(([f]) => d.series[f])) {
    const all = known[yearly ? 'yearly' : 'countries'][id];
    if (!all) continue;
    const when = d.t.map((x) => month(x).slice(0, yearly ? 4 : 7)), own = (i) => !strict || all[when[i]], whole = d.series[lump].map((x, i) => (own(i) ? x : null)), left = d.series[lump].map((x, i) => (own(i) ? null : x));
    if (whole.every((x) => x == null)) continue;
    const out = Object.keys(all).sort(), n = yearly ? 1 : 12, shares = {};
    const fuels = Object.keys(names).filter((f) => f !== 'solar' || !d.resolution.startsWith('PT')); // a month's share says nothing about solar at a given hour
    const basis = (m) => (all[m] ? [m] : m < out[0] ? out.slice(0, n) : out.filter((k) => k < m).slice(-n)); // the last ones before it
    const of = (m) => (shares[m] ||= (() => {
      const from = basis(m), v = fuels.map((f) => from.reduce((a, k) => a + (all[k][names[f]] || 0), 0)), sum = v.reduce((a, x) => a + x, 0);
      return v.map((x) => x / sum);
    })());
    const size = (v) => v.reduce((a, x) => a + (x || 0), 0);
    if (left.some((x) => x != null)) series[lump] = left; else delete series[lump];
    measured[lump] = whole;
    const split = fuels.map((f, k) => [f, whole.map((x, i) => (x == null ? null : x * of(when[i])[k]))]), kept = split.filter(([, v]) => size(v) > 0.005 * size(whole));
    if (!kept.length) kept.push(split[0]);
    const used = [...new Set(when.filter((_, i) => whole[i] != null))].sort(), gwh = (m, f) => Math.round(basis(m).reduce((a, k) => a + (all[k][names[f]] || 0), 0) * 10) / 10;
    methods.push({ of: lump, fuels: kept.map(([f]) => f), how: `Each fuel is its part of the published "${lump}" figure, by the proportions the statistics have for that ${yearly ? 'year' : 'month'} (from: the ${yearly ? 'years' : 'months'} used, where they are not out yet)`,
      per: yearly ? 'year' : 'month', sources: SHARES[id] || [yearly ? YEARS : EUROSTAT],
      shares: Object.fromEntries(used.map((m) => { const from = basis(m), note = from.length === 1 && known.notes?.[id]?.[from[0]]; return [m, { from: from.length > 1 ? `${from[0]}/${from.at(-1)}` : from[0], gwh: Object.fromEntries(kept.map(([f]) => [f, gwh(m, f)])), ...(note && { note }) }]; })) });
    const sums = whole.map((_, i) => kept.reduce((a, [, v]) => a + (v[i] || 0), 0)); // the smallest are left out, and the rest make up the whole
    kept.forEach(([f, v], k) => {
      const mine = v.map((x, i) => (x == null ? null : sums[i] ? (x * whole[i]) / sums[i] : k ? 0 : whole[i]));
      if (d.series[f]) measured[f] = d.series[f];
      series[f] = series[f] ? series[f].map((x, i) => (x == null ? mine[i] : x + (mine[i] || 0))) : mine;
      est.add(f);
    });
  }
  if (!est.size) return d;
  for (const f of est) series[f] = series[f].map((x) => (x == null ? null : Math.round(x * 10) / 10));
  return { ...d, series: Object.fromEntries(Object.keys(FUELS).filter((f) => series[f]).map((f) => [f, series[f]])), est: [...before, ...est], est_sources: [...new Set(methods.flatMap((m) => m.sources))], est_method: [...(d.est_method || []), ...methods], measured };
}

// Days out of public/data/history: files as they are there, days counted from 1970, from and to such days or infinite.
// A country is the sum of its own zones; a day one of them is missing is left out rather than shown too low. The load can go on for longer than the fuels.
export const dayOf = (date) => Date.parse(date) / 864e5;
export function joinDays(files, from = -Infinity, to = Infinity) {
  const first = files.map((f) => dayOf(f.first)), a = Math.max(from, ...first), z = Math.min(to, ...files.map((f, k) => first[k] + f.load.length));
  const list = Array.from({ length: Math.max(0, z - a) }, (_, i) => a + i);
  const has = (f, i) => (Object.keys(f.series).length ? Object.values(f.series) : [f.load]).some((v) => v[i] != null); // some places have load only
  const sum = (d, pick) => { let s = null; files.forEach((f, k) => { const v = pick(f)?.[d - first[k]]; if (v != null) s = (s ?? 0) + v; }); return s; };
  const l = list.filter((d) => files.every((f, k) => f.load[d - first[k]] != null)), own = list.filter((d) => files.every((f, k) => has(f, d - first[k]))), t = own.length ? own : l;
  const names = Object.keys(FUELS).filter((k) => files.some((f) => f.series[k]));
  const series = Object.fromEntries(names.map((k) => [k, own.map((d) => sum(d, (f) => f.series[k]))]).filter(([, v]) => v.some((x) => x != null)));
  return { t, series, load: { t: l, mw: l.map((d) => sum(d, (f) => f.load)) } };
}
