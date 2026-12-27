// Latin America and the Caribbean, read straight from each operator. Direct when asked for: Costa Rica, Bolivia, Guatemala, Barbados.
// Panama, Nicaragua and Ecuador show only today, so europe.js collects them. (Uruguay and Peru are in europe.js, Brazil in sources.js.)
import { HOUR, iso, getJson, getRaw, build } from './common.js';
import { daysOf } from './asia.js';

const Q = 15 * 60e3, NONE = 'No licence stated by the source';
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase(); // without accents
const clock = (s, ahead) => Date.parse(`${s.slice(0, 10)}T${s.slice(11, 19)}Z`) - ahead; // '2026-12-26 13:00:00' on a clock that is `ahead` of UTC

/* ---------------- Costa Rica: ICE's grid operator (DOCSE), hourly by plant, load every 15 min, since 2012 ---------------- */
const ICE = { HIDROELECTRICA: 'hydro', GEOTERMICA: 'geothermal', EOLICA: 'wind', SOLAR: 'solar', TERMICA: 'thermal', BAGAZO: 'biomass', BIOGAS: 'biomass', INTERCAMBIO: null };
export async function cr({ since, until }) {
  const base = 'https://apps.grupoice.com/CenceWeb/data/sen/json', ahead = -6 * HOUR, days = daysOf({ since, until }, ahead), now = Date.now(), rows = [], load = new Map();
  const flat = (d) => d.replaceAll('-', ''), inside = (ms) => ms >= since && ms < until && ms < now;
  const today = iso(now + ahead).slice(0, 10);
  const [quarters, live, ...hours] = await Promise.all([
    getJson(`${base}/DemandaMW?intervalo=15&inicio=${flat(days[0])}&fin=${flat(days.at(-1))}`),
    days.at(-1) === today ? getJson(`${base}/OperacionTiempoReal?fecha=${flat(today)}%2023:59:59`) : { data: [] }, // the file above fills in only after the day
    ...days.map((d) => { const [y, m, n] = d.split('-').map(Number); return getJson(`${base}/EnergiaHorariaFuentePlanta?anno=${y}&mes=${m}&dia=${n}`); }),
  ]);
  for (const r of live.data || []) if (r.demanda > 0) load.set(clock(r.fecha, ahead), r.demanda);
  for (const r of quarters.data || []) if (r.MW > 0) load.set(clock(r.fechaHora, ahead), r.MW);
  for (const { data } of hours) for (const r of data || []) {
    const f = ICE[plain(r.fuente)], ms = clock(r.fecha, ahead);
    if (f !== null && inside(ms)) rows.push([ms, f || 'other', Math.max(0, r.dato || 0)]);
  }
  const fuels = new Set(rows.map((r) => r[1]));
  for (const ms of new Set(rows.map((r) => r[0]))) for (const f of fuels) rows.push([ms, f, 0]); // plants that stand still are left out of the file
  return build(rows, {
    resolution: 'PT1H', source: { name: 'ICE (DOCSE)', url: 'https://apps.grupoice.com/CenceWeb/CenceMain.jsf', licence: NONE, credit: 'Instituto Costarricense de Electricidad' },
    note: 'Sum of the plants. Exchange with neighbours is not generation.', load: { rows: [...load].filter(([ms]) => inside(ms)), resolution: 'PT15M', note: 'Demand.' },
  });
}

/* ---------------- Bolivia: CNDC, 15 min, since March 2024 ---------------- */
// 96 values a day; the first is the quarter that ends at 00:15. -1 is a quarter still to come.
// On a few days in 2025 departments have a negative demand: those quarters are left out,
// and so is demand far from generation, as Bolivia hardly trades power: then part of it is missing.
const CNDC_BO = { TERMO: 'thermal', HIDRO: 'hydro', SOLAR: 'solar', EOL: 'wind', BAGAZO: 'biomass' };
export async function bo({ since, until }) {
  const ahead = -4 * HOUR, rows = [], sums = new Map(), ask = (what, d) => getJson(`https://www.cndc.bo/wp-json/cndc/v1/rt/${what}?fecha=${d}`);
  await Promise.all(daysOf({ since, until }, ahead).map(async (d) => {
    const start = Date.parse(`${d}T00:00Z`) - ahead, [gen, use] = await Promise.all([ask('generacion', d), ask('demanda', d)]);
    const each = (s, add) => (s.valores || []).forEach((v, i) => { const ms = start + i * Q; if (v !== -1 && v !== null && ms >= since && ms < until) add(ms, v); });
    for (const s of gen) if (CNDC_BO[s.codigo]) each(s, (ms, v) => rows.push([ms, CNDC_BO[s.codigo], Math.max(0, v)]));
    const places = use.filter((s) => !/^(prev|tot)/i.test(s.codigo)); // the departments, without the forecast
    for (const s of places) each(s, (ms, v) => { const x = sums.get(ms) || [0, 0]; sums.set(ms, [x[0] + v, x[1] + (v > 0 ? 1 / places.length : 0)]); });
  }));
  const made = new Map();
  for (const [ms, , v] of rows) made.set(ms, (made.get(ms) || 0) + v);
  const fits = (ms, v) => v > 0.8 * made.get(ms) && v < 1.25 * made.get(ms);
  return build(rows, {
    resolution: 'PT15M', source: { name: 'CNDC (Bolivia)', url: 'https://www.cndc.bo/', licence: NONE, credit: 'Comité Nacional de Despacho de Carga' },
    note: 'Generation on the national interconnected system.', load: { rows: [...sums].filter(([ms, x]) => x[1] > 0.99 && fits(ms, x[0])).map(([ms, x]) => [ms, x[0]]), resolution: 'PT15M', note: 'Demand of all departments.' },
  });
}

/* ---------------- Guatemala: AMM, a reading on every hour, since July 2025 ---------------- */
const AMM = { AGUA: 'hydro', BIOGAS: 'biomass', BIOMASA: 'biomass', 'BIOMASA/CARBON': 'other', BUNKER: 'oil', DIESEL: 'oil', CARBON: 'coal', 'CARBON/PETCOKE': 'coal', 'GAS NATURAL': 'gas', IRRADIACION: 'solar', SYNGAN: 'other', VAPOR: 'geothermal', VIENTO: 'wind' };
export async function gt({ since, until }) {
  const ahead = -6 * HOUR, now = Date.now(), rows = [], lrows = [];
  await Promise.all(daysOf({ since: since - HOUR, until }, ahead).map(async (d) => { // hour 24 of a day is the next midnight
    const start = Date.parse(`${d}T00:00Z`) - ahead, all = await getJson(`https://wl12.amm.org.gt/GraficaPW/graficaCombustible?dt=${d.split('-').reverse().join('/')}`);
    const use = Object.fromEntries(all.filter((r) => r.tipo === 'DEM SNI').map((r) => [r.hora, r.potencia]));
    for (const r of all) {
      const ms = start + r.hora * HOUR, f = AMM[plain(r.tipo || '')];
      if (!(use[r.hora] > 0) || ms < since || ms >= until || ms > now) continue; // hours to come are all zero
      if (f) rows.push([ms, f, Math.max(0, r.potencia)]);
      else if (r.tipo === 'DEM SNI') lrows.push([ms, r.potencia]);
    }
  }));
  return build(rows, {
    resolution: 'PT1H', source: { name: 'AMM', url: 'https://www.amm.org.gt/', licence: NONE, credit: 'Administrador del Mercado Mayorista (Guatemala)' },
    note: 'Exchange with neighbours is not generation. Coal includes petcoke; other is plants that burn both biomass and coal.', load: { rows: lrows, resolution: 'PT1H', note: 'Demand of the national system.' },
  });
}

/* ---------------- Barbados: the energy ministry's dashboard, hourly, yesterday each morning, since March 2023 ---------------- */
const BB = { 'monitored solar production': 'solar', 'monitored wind production': 'wind', 'storage discharging': 'storage', 'fossil production': 'thermal', 'net demand': 'load' };
export async function bb({ since, until }) {
  const base = 'https://dataservices.acelerex.com/api', ahead = -4 * HOUR, DAY = 24 * HOUR;
  const { accessToken } = await getJson(`${base}/authentication`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"dashboardId":"barbados","strategy":"jwt-public"}' }); // the key every visitor of the page gets
  const rows = [], lrows = [], today = iso(Date.now() + ahead).slice(0, 10);
  await Promise.all(daysOf({ since, until }, ahead).filter((d) => d < today).map(async (d) => {
    const q = new URLSearchParams({ name: 'operational-data', '$sort[created_at]': '-1', '$limit': '3', 'created_at[$lt]': iso(Date.parse(`${d}T00:00Z`) + 2 * DAY) }); // sent the next day, or stamped with the day itself for older ones
    const { data } = await getJson(`${base}/barbados/uploads?${q}`, { headers: { authorization: `Bearer ${accessToken}` } });
    const [head, ...body] = data.map((x) => x.data.data).find((x) => x[1]?.[0]?.startsWith(d)) || [[]];
    const col = head.map((h) => BB[h.replace(/^24 hr /i, '').trim().toLowerCase()]);
    for (const r of body) {
      const ms = Date.parse(`${r[0].slice(0, 13)}:00Z`) - ahead; // the minutes are misspelt in older ones
      if (!(ms >= since && ms < until)) continue;
      col.forEach((f, i) => { if (f && r[i] !== '') (f === 'load' ? lrows : rows).push(f === 'load' ? [ms, Number(r[i])] : [ms, f, Math.max(0, Number(r[i]))]); });
    }
  }));
  return build(rows, {
    resolution: 'PT1H', source: { name: 'Ministry of Energy, Barbados', url: 'https://energy.gov.bb/dashboard/', licence: NONE, credit: 'Government of Barbados' },
    note: 'Solar is the monitored plants, without most rooftops.', load: { rows: lrows, resolution: 'PT1H', note: 'Net demand.' },
  });
}

/* ---------------- Collected by europe.js: { ms: { fuel: MW, load: MW } } ---------------- */
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Panama: CND, the readings of this moment. Thermal units are named, which tells their fuel; the rest run on bunker or diesel.
const UNIT = [[/^(Costa Norte|Proyecto Gatún)/, 'gas'], [/^(Cobre Panamá|BLM)/, 'coal'], [/^(Biomasa|Ingenio)/, 'biomass']];
export async function pa() {
  const base = 'https://sitr.cnd.com.pa/m/pub/data', [gen, sin] = await Promise.all([getJson(`${base}/gen.json`), getJson(`${base}/sin.json`)]);
  const [, d, m, y, h, mi] = gen.update.match(/(\d+)-(\w+)-(\d+) (\d+):(\d+)/), ms = Date.UTC(y, MONTHS.indexOf(m.toLowerCase()), d, Number(h) + 5, mi);
  const v = (k) => Math.max(0, Number(gen.pie.find((x) => plain(x.name).startsWith(k))?.value) || 0), o = { gas: 0, coal: 0, biomass: 0 };
  for (const u of gen.unit) { const f = UNIT.find(([r]) => r.test(u.name))?.[1]; if (f) o[f] += Math.max(0, Number(u.value) || 0); }
  const load = Number(sin.data.find((x) => x.name === 'Carga total')?.value);
  if (!v('HIDR') || !(load > 0)) return {};
  return { [Math.round(ms / 600e3) * 600e3]: { hydro: v('HIDR'), solar: v('SOLAR'), wind: v('EOLIC'), ...o, oil: Math.max(0, v('TERM') - o.gas - o.coal - o.biomass), load } };
}

// Nicaragua: CNDC, today's hours so far. MER is exchange with the regional market.
const CNDC_NI = { TERMICA: 'thermal', HIDROELECTRICA: 'hydro', GEOTERMICA: 'geothermal', BIOMASA: 'biomass', EOLICA: 'wind', SOLAR: 'solar', MER: null };
export async function ni() {
  const d = await getJson('https://www.cndc.gob.ni/graficos/consultarGeneracionPorTipo'), out = {};
  for (const r of d.DemandaReal) if (Number(r.demanda) > 0) out[clock(r.fecha_hora, -6 * HOUR)] = { load: Number(r.demanda) };
  for (const r of d.GeneracionTipo) {
    const o = out[clock(r.fecha_hora, -6 * HOUR)], f = CNDC_NI[plain(r.tipo)];
    if (o && f !== null) o[f || 'other'] = (o[f || 'other'] || 0) + Math.max(0, Number(r.valor) || 0);
  }
  return out;
}

// Ecuador: CENACE's page holds its charts as data: today so far, and the latest day it has checked.
const CENACE = { HIDRAULICA: 'hydro', TERMICA: 'thermal', RENOVABLE: 'other', 'DEMANDA NACIONAL': 'load' };
const values = (v) => { // a plain list, or 64-bit numbers packed as base64
  if (!v?.bdata) return v || [];
  if (v.dtype !== 'f8') throw new Error('CENACE changed how it packs its numbers');
  const b = Uint8Array.from(atob(v.bdata), (c) => c.charCodeAt(0)), view = new DataView(b.buffer);
  return Array.from({ length: b.length / 8 }, (_, i) => view.getFloat64(8 * i, true));
};
function firstList(s) { // the JSON list that s starts with
  const from = s.indexOf('[');
  for (let i = from, deep = 0, quoted = false; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true;
    else if (c === '[') deep++;
    else if (c === ']' && --deep === 0) return JSON.parse(s.slice(from, i + 1));
  }
  throw new Error('CENACE changed its page');
}
export async function ec() {
  const page = await getRaw('https://www.cenace.gob.ec/info-operativa/InformacionOperativa.htm', 'text'), out = {};
  const day = (s) => { const m = s.match(/(\d{1,2}) de (\w+) de (\d{4})/); return m && Date.UTC(m[3], MONTHS.indexOf(m[2].toLowerCase()), m[1]) + 5 * HOUR; };
  const starts = [day(page), day(page.slice(page.lastIndexOf('OPERATIVA DIARIA')))]; // the first chart is today, the second the checked day
  const charts = page.split('Plotly.newPlot(').slice(1).filter((s) => s.includes('DEMANDA NACIONAL')).slice(0, 2).map(firstList);
  charts.forEach((lines, k) => {
    if (!starts[k] || (k && starts[1] >= starts[0])) return;
    for (const s of lines) {
      const f = CENACE[plain(s.name || '')], y = f ? values(s.y) : [], x = values(s.x);
      y.forEach((v, i) => { const [h, mi] = x[i].split(':').map(Number); if (Number.isFinite(v) && v >= 0) (out[starts[k] + (h * 60 + mi) * 60e3] ||= {})[f] = v; });
    }
  });
  return Object.fromEntries(Object.entries(out).filter(([, o]) => o.load > 0 && o.hydro > 0));
}
