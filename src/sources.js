// Generation by fuel type, at each source's finest resolution, normalised to one shape:
// { country, unit: 'MW', resolution, t: [ISO UTC], series: { fuel: [MW|null] }, source, note }
// Pure fetch-based code so it runs in the Worker and, for testing, in a browser.

export const FUELS = {
  nuclear: 'Nuclear', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil',
  thermal: 'Thermal (all fuels)', biomass: 'Biomass', hydro: 'Hydro', pumped_storage: 'Pumped storage',
  wind_onshore: 'Wind onshore', wind_offshore: 'Wind offshore', wind: 'Wind', solar: 'Solar',
  geothermal: 'Geothermal', storage: 'Batteries', other: 'Other',
};

const HOUR = 3600e3;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const getJson = async (url, init) => {
  const r = await fetch(url, { ...init, headers: { 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', accept: 'application/json', ...(init?.headers || {}) } });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
};

// Collect rows of [timeMs, fuel, MW] into the common shape (values with the same time and fuel are added).
function build(rows, meta) {
  const times = new Map();
  const fuels = new Set();
  for (const [ms, fuel, v] of rows) {
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    fuels.add(fuel);
    let o = times.get(ms);
    if (!o) times.set(ms, (o = {}));
    o[fuel] = (o[fuel] || 0) + v;
  }
  const t = [...times.keys()].sort((a, b) => a - b);
  // drop a trailing time step where most fuels are still missing (partly published)
  while (t.length && Object.keys(times.get(t[t.length - 1])).length < fuels.size * 0.6) t.pop();
  const order = Object.keys(FUELS).filter((f) => fuels.has(f));
  const load = meta.load; delete meta.load;
  const series = {};
  for (const f of order) series[f] = t.map((ms) => { const v = times.get(ms)[f]; return v === undefined ? null : Math.round(v * 10) / 10; });
  return { unit: 'MW', ...meta, t: t.map(iso), series, load: load ? loadSeries(load.rows, load) : null };
}
function loadSeries(rows, { resolution, note }) {
  const m = new Map();
  for (const [ms, v] of rows) if (v !== null && v !== undefined && !Number.isNaN(v)) m.set(ms, v);
  const t = [...m.keys()].sort((a, b) => a - b);
  return { resolution, note, t: t.map(iso), mw: t.map((ms) => Math.round(m.get(ms) * 10) / 10) };
}

/* ---------------- Germany: SMARD (Bundesnetzagentur), 15 min ---------------- */
const SMARD = { 1223: 'lignite', 1224: 'nuclear', 1225: 'wind_offshore', 1226: 'hydro', 1227: 'other', 1228: 'other',
  4066: 'biomass', 4067: 'wind_onshore', 4068: 'solar', 4069: 'coal', 4070: 'pumped_storage', 4071: 'gas' };
async function de(since) {
  const base = 'https://www.smard.de/app/chart_data';
  const idx = await getJson(`${base}/4071/DE/index_quarterhour.json`);
  const ts = idx.timestamps.filter((x) => x >= since - 7 * 24 * HOUR).slice(-2);
  const rows = [], lrows = [];
  const all = { ...SMARD, 410: 'LOAD' };
  await Promise.all(Object.entries(all).flatMap(([id, fuel]) => ts.map(async (stamp) => {
    let d;
    try { d = await getJson(`${base}/${id}/DE/${id}_DE_quarterhour_${stamp}.json`); } catch { return; } // e.g. nuclear, which ended in April 2023
    for (const [ms, v] of d.series) if (ms >= since && v !== null) (fuel === 'LOAD' ? lrows.push([ms, v * 4]) : rows.push([ms, fuel, v * 4])); // MWh per 15 min -> MW
  })));
  return build(rows, {
    country: 'DE', resolution: 'PT15M',
    source: { name: 'SMARD (Bundesnetzagentur)', url: 'https://www.smard.de', licence: 'CC BY 4.0', credit: 'Bundesnetzagentur | SMARD.de' },
    note: 'Net generation fed into the grid, converted from MWh per quarter hour to MW.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Total grid load (Netzlast).' },
  });
}

/* ---------------- France: éCO2mix (RTE) via ODRÉ, 15 min ---------------- */
async function fr(since) {
  const q = new URLSearchParams({
    select: 'date_heure,consommation,nucleaire,gaz,charbon,fioul,eolien,eolien_terrestre,eolien_offshore,solaire,hydraulique,hydraulique_step_turbinage,bioenergies,destockage_batterie',
    where: `date_heure >= date'${iso(since)}' and nucleaire is not null`,
    order_by: 'date_heure',
  });
  const d = await getJson(`https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/eco2mix-national-tr/exports/json?${q}`);
  const rows = [], lrows = [];
  for (const r of d) {
    const ms = Date.parse(r.date_heure);
    lrows.push([ms, r.consommation]);
    const step = Number(r.hydraulique_step_turbinage) || 0;
    rows.push([ms, 'nuclear', r.nucleaire], [ms, 'gas', r.gaz], [ms, 'coal', r.charbon], [ms, 'oil', r.fioul],
      [ms, 'solar', r.solaire], [ms, 'biomass', r.bioenergies], [ms, 'storage', r.destockage_batterie],
      [ms, 'hydro', r.hydraulique === null ? null : r.hydraulique - step], [ms, 'pumped_storage', step]);
    if (r.eolien_terrestre !== null && r.eolien_terrestre !== undefined) rows.push([ms, 'wind_onshore', r.eolien_terrestre], [ms, 'wind_offshore', r.eolien_offshore]);
    else rows.push([ms, 'wind_onshore', r.eolien]);
  }
  return build(rows, {
    country: 'FR', resolution: 'PT15M',
    source: { name: 'éCO2mix, RTE via ODRÉ', url: 'https://odre.opendatasoft.com/explore/dataset/eco2mix-national-tr/', licence: 'Licence Ouverte 2.0', credit: 'RTE / ODRÉ' },
    note: 'Real-time data, later replaced by consolidated figures.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Consumption, mainland France.' },
  });
}

/* ---------------- Great Britain: Elexon BMRS FUELINST, 5 min ---------------- */
const ELEXON = { CCGT: 'gas', OCGT: 'gas', COAL: 'coal', OIL: 'oil', NUCLEAR: 'nuclear', WIND: 'wind', NPSHYD: 'hydro', PS: 'pumped_storage', BIOMASS: 'biomass', OTHER: 'other' };
async function gb(since) {
  const q = new URLSearchParams({ publishDateTimeFrom: iso(since), publishDateTimeTo: iso(Date.now()) });
  const d = await getJson(`https://data.elexon.co.uk/bmrs/api/v1/datasets/FUELINST/stream?${q}`);
  const rows = [];
  for (const r of d) { const f = ELEXON[r.fuelType]; if (f) rows.push([Date.parse(r.startTime), f, r.generation]); }
  const day = (ms) => iso(ms).slice(0, 10);
  const dem = await getJson(`https://data.elexon.co.uk/bmrs/api/v1/demand/outturn/stream?settlementDateFrom=${day(since)}&settlementDateTo=${day(Date.now())}`);
  const lrows = dem.filter((r) => Date.parse(r.startTime) >= since).map((r) => [Date.parse(r.startTime), r.initialDemandOutturn]);
  return build(rows, {
    country: 'GB', resolution: 'PT5M',
    source: { name: 'Elexon BMRS (FUELINST)', url: 'https://bmrs.elexon.co.uk', licence: 'BMRS licence', credit: 'Elexon' },
    note: 'Transmission-connected generation. Solar and small wind on local networks are not included.',
    load: { rows: lrows, resolution: 'PT30M', note: 'Initial national demand outturn (INDO); demand met by local solar and wind is not included.' },
  });
}

/* ---------------- Belgium: Elia Open Data ods201, 15 min ---------------- */
const ELIA = { 'Nuclear': 'nuclear', 'Fossil Gas': 'gas', 'Fossil Hard coal': 'coal', 'Fossil Oil': 'oil', 'Wind Onshore': 'wind_onshore',
  'Wind Offshore': 'wind_offshore', 'Solar': 'solar', 'Biomass': 'biomass', 'Hydro Run-of-river and poundage': 'hydro',
  'Hydro Pumped Storage': 'pumped_storage', 'Energy Storage': 'storage', 'Waste': 'other', 'Other': 'other' };
async function be(since) {
  const q = new URLSearchParams({ select: 'datetime,fueltypeentsoe,generatedpower', where: `datetime >= date'${iso(since)}'`, order_by: 'datetime' });
  const d = await getJson(`https://opendata.elia.be/api/explore/v2.1/catalog/datasets/ods201/exports/json?${q}`);
  const rows = d.map((r) => [Date.parse(r.datetime), ELIA[r.fueltypeentsoe] || 'other', r.generatedpower]);
  const lq = new URLSearchParams({ select: 'datetime,eliagridload', where: `datetime >= date'${iso(since)}'`, order_by: 'datetime' });
  const ld = await getJson(`https://opendata.elia.be/api/explore/v2.1/catalog/datasets/ods003/exports/json?${lq}`);
  const lrows = ld.map((r) => [Date.parse(r.datetime), r.eliagridload]);
  return build(rows, {
    country: 'BE', resolution: 'PT15M',
    source: { name: 'Elia Open Data (ods201)', url: 'https://opendata.elia.be/explore/dataset/ods201/', licence: 'CC BY 4.0', credit: 'Elia' },
    note: 'Published with a delay of a few hours.',
    load: { rows: lrows, resolution: 'PT15M', note: 'Load on the Elia grid.' },
  });
}

/* ---------------- Denmark: Energinet Energi Data Service, 5 min ---------------- */
async function dk(since) {
  const q = new URLSearchParams({ start: iso(since).slice(0, 16), timezone: 'UTC', limit: '0', sort: 'Minutes5UTC asc',
    columns: 'Minutes5UTC,PriceArea,ProductionLt100MW,ProductionGe100MW,OffshoreWindPower,OnshoreWindPower,SolarPower,ExchangeGreatBelt,ExchangeGermany,ExchangeNetherlands,ExchangeGreatBritain,ExchangeNorway,ExchangeSweden,BornholmSE4' });
  const d = await getJson(`https://api.energidataservice.dk/dataset/ElectricityProdex5MinRealtime?${q}`);
  const rows = [], lrows = [];
  const X = ['ExchangeGreatBelt', 'ExchangeGermany', 'ExchangeNetherlands', 'ExchangeGreatBritain', 'ExchangeNorway', 'ExchangeSweden', 'BornholmSE4'];
  const P = ['ProductionGe100MW', 'ProductionLt100MW', 'OffshoreWindPower', 'OnshoreWindPower', 'SolarPower'];
  for (const r of d.records) {
    const ms = Date.parse(r.Minutes5UTC + 'Z');
    if (P.every((k) => r[k] !== null)) lrows.push([ms, P.concat(X).reduce((a, k) => a + (r[k] ?? 0), 0)]);
    rows.push([ms, 'thermal', (r.ProductionGe100MW ?? 0) + (r.ProductionLt100MW ?? 0)], [ms, 'wind_offshore', r.OffshoreWindPower],
      [ms, 'wind_onshore', r.OnshoreWindPower], [ms, 'solar', r.SolarPower]);
  }
  return build(rows, {
    country: 'DK', resolution: 'PT5M',
    source: { name: 'Energi Data Service (Energinet)', url: 'https://www.energidataservice.dk/tso-electricity/ElectricityProdex5MinRealtime', licence: 'CC BY 4.0', credit: 'Energinet' },
    note: 'DK1 and DK2 added together. In this real-time dataset, thermal plants are not split by fuel.',
    load: { rows: sumByTime(lrows), resolution: 'PT5M', note: 'Calculated as production plus net imports (DK1 + DK2).' },
  });
}

function sumByTime(rows) { const m = new Map(); for (const [ms, v] of rows) m.set(ms, (m.get(ms) || 0) + v); return [...m.entries()]; }

/* ---------------- United States: EIA-930, hourly (needs a free EIA API key) ---------------- */
const EIA = { COL: 'coal', NG: 'gas', NUC: 'nuclear', OIL: 'oil', WAT: 'hydro', PS: 'pumped_storage', SUN: 'solar', SNB: 'solar', WND: 'wind', GEO: 'geothermal', BAT: 'storage', OTH: 'other' };
async function us(since, env) {
  if (!env?.EIA_KEY) throw Object.assign(new Error('EIA API key not set yet'), { status: 503 });
  const q = new URLSearchParams({ api_key: env.EIA_KEY, frequency: 'hourly', 'data[0]': 'value', 'facets[respondent][]': 'US48',
    start: iso(since).slice(0, 13), 'sort[0][column]': 'period', 'sort[0][direction]': 'asc', length: '5000' });
  const d = await getJson(`https://api.eia.gov/v2/electricity/rto/fuel-type-data/data/?${q}`);
  const rows = d.response.data.map((r) => [Date.parse(r.period + ':00Z'), EIA[r.fueltype] || 'other', Number(r.value)]);
  q.set('facets[type][]', 'D');
  const ld = await getJson(`https://api.eia.gov/v2/electricity/rto/region-data/data/?${q}`);
  const lrows = ld.response.data.map((r) => [Date.parse(r.period + ':00Z'), Number(r.value)]);
  return build(rows, {
    country: 'US', resolution: 'PT1H',
    source: { name: 'U.S. EIA Hourly Electric Grid Monitor (EIA-930)', url: 'https://www.eia.gov/electricity/gridmonitor/', licence: 'Public domain', credit: 'U.S. Energy Information Administration' },
    note: 'Lower 48 states.',
    load: { rows: lrows, resolution: 'PT1H', note: 'Demand, lower 48 states.' },
  });
}

export const SOURCES = { DE: de, FR: fr, GB: gb, BE: be, DK: dk, US: us };

export async function getGeneration(country, env, hours = 48) {
  const fn = SOURCES[country];
  if (!fn) throw Object.assign(new Error('No live generation data for this country yet'), { status: 404 });
  const since = Math.floor((Date.now() - hours * HOUR) / (15 * 60e3)) * 15 * 60e3;
  const out = await fn(since, env);
  return { ...out, fuels: Object.fromEntries(Object.keys(out.series).map((f) => [f, FUELS[f]])), fetched: iso(Date.now()) };
}
