// Helpers shared by the readers in sources.js and europe.js.

export const FUELS = {
  nuclear: 'Nuclear', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil',
  thermal: 'Thermal', biomass: 'Biomass', hydro: 'Hydro', pumped_storage: 'Pumped storage',
  wind_onshore: 'Wind onshore', wind_offshore: 'Wind offshore', wind: 'Wind', solar: 'Solar',
  geothermal: 'Geothermal', storage: 'Batteries', waste: 'Waste', oil_shale: 'Oil shale', renewable: 'Renewables', other: 'Other', rest: 'All other sources', total: 'All sources together',
};

export const HOUR = 3600e3;
export const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
// Local preview only: hosts that block browser requests are fetched through the dev server.
const PROXY_HOSTS = ['api.energidataservice.dk', 'www.smartgriddashboard.com', 'data.fingrid.fi', 'nemweb.com.au', 'api.opendata.esett.com', 'dashboard.elering.ee',
  'api.raporty.pse.pl', 'www.ceps.cz', 'rtdwweb.mavir.hu', 'www.eles.si', 'www.eso.bg', 'driftsdata.statnett.no', 'api.elhub.no',
  'www.transelectrica.ro', 'moldelectrica.md', 'www.litgrid.eu', 'www.nosbih.ba', 'data.wa.aemo.com.au', 'pronos.adme.com.uy', 'opendata-corse.edf.fr', 'opendata-guadeloupe.edf.fr', 'www.hops.hr', 'tsoc.org.cy', 'www.coes.org.pe', 'npp.gov.in', 'admin.gse.com.ge',
  'www.ast.lv', 'apps.grupoice.com', 'www.cndc.bo', 'wl12.amm.org.gt', 'dataservices.acelerex.com', 'sitr.cnd.com.pa', 'www.cndc.gob.ni', 'www.cenace.gob.ec', 'grafik.kraftnat.ax',
  'dashboard.energy.mn', 'gendata.pucsl.gov.lk', 'ytbsbilgi.teias.gov.tr', 'www.amprion.net', 'integra.ons.org.br', 'www.transpower.co.nz', 'mis.nyiso.com', 'netztransparenz.tennet.eu', 'epsis.kpx.or.kr', 'kostt.com'];
const viaProxy = (url) => (globalThis.GT_DEV_PROXY && PROXY_HOSTS.includes(new URL(url).host) ? `/__proxy?u=${encodeURIComponent(url)}` : url);
export const getJson = async (url, init) => {
  const r = await fetch(viaProxy(url), { ...init, headers: { 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', accept: 'application/json', ...(init?.headers || {}) } });
  if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${r.status}`), { wait: Number(r.headers.get('retry-after')) || 0 });
  return r.json();
};

// range: only this part of a large file, such as 'bytes=0-9999'.
export const getRaw = async (url, kind, range) => {
  const r = await fetch(viaProxy(url), { headers: { 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', ...(range && { range }) } });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  if (range && r.status !== 206) { await r.body?.cancel(); throw new Error(`${new URL(url).host} sent the whole file instead of a part`); }
  return kind === 'text' ? r.text() : r.arrayBuffer();
};

// Collect rows of [timeMs, fuel, MW] into the common shape (values with the same time and fuel are added).
export function build(rows, meta) {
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
  // drop a trailing time step where most fuels are still missing (partly published), unless the source says each step is whole
  const { whole } = meta; delete meta.whole;
  while (!whole && t.length && Object.keys(times.get(t[t.length - 1])).length < fuels.size * 0.6) t.pop();
  const order = Object.keys(FUELS).filter((f) => fuels.has(f));
  const { load, flow } = meta; delete meta.load; delete meta.flow;
  const series = {};
  for (const f of order) series[f] = t.map((ms) => { const v = times.get(ms)[f]; return v === undefined ? null : Math.round(v * 10) / 10; });
  return { unit: 'MW', ...meta, t: t.map(iso), series, load: load ? loadSeries(load.rows, load) : null,
    ...(flow?.rows.length && borders(flow)) };
}
// What crosses the borders, MW coming in, below zero when it goes out: the net of all ([ms, MW]), and per neighbour where that is known ([ms, neighbour, MW]).
// A neighbour is a country code, or a zone of the same country. A moment counts once every neighbour is in.
function borders({ rows, resolution, note = 'Net import from neighbours as measured on the borders; below zero is net export.' }) {
  if (rows[0].length === 2) return { net_import: loadSeries(rows, { resolution, note }) };
  const by = new Map(), names = [...new Set(rows.map((r) => r[1]))];
  for (const [ms, name, v] of rows) { if (v === null || v === undefined || Number.isNaN(v)) continue; const o = by.get(ms) || by.set(ms, {}).get(ms); o[name] = (o[name] || 0) + v; }
  const t = [...by.keys()].filter((ms) => names.every((k) => by.get(ms)[k] !== undefined)).sort((a, b) => a - b), sum = (o) => names.reduce((a, k) => a + o[k], 0);
  if (!t.length) return {};
  return { net_import: loadSeries(t.map((ms) => [ms, sum(by.get(ms))]), { resolution, note }),
    flows: { resolution, note: 'Import from each neighbour as measured on the border; below zero is export.', t: t.map(iso),
      series: Object.fromEntries(names.filter((k) => t.some((ms) => by.get(ms)[k])).map((k) => [k, t.map((ms) => Math.round(by.get(ms)[k] * 10) / 10)])) } };
}
function loadSeries(rows, { resolution, note }) {
  const m = new Map();
  for (const [ms, v] of rows) if (v !== null && v !== undefined && !Number.isNaN(v)) m.set(ms, v);
  const t = [...m.keys()].sort((a, b) => a - b);
  return { resolution, note, t: t.map(iso), mw: t.map((ms) => Math.round(m.get(ms) * 10) / 10) };
}
// A page or service that needs more than a plain GET.
export const fetchOk = async (url, init) => {
  const r = await fetch(viaProxy(url), { ...init, headers: { 'user-agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', ...(init?.headers || {}) } });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r;
};

// Local time in a time zone: a moment's [year, month, day] (and hour, minute), and the way back to UTC milliseconds.
const clocks = {};
export function localDay(ms, tz, withTime = false) {
  clocks[tz] ||= new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(clocks[tz].formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return withTime ? [p.year, p.month, p.day, p.hour, p.minute] : [p.year, p.month, p.day];
}
export function localMs(tz, y, m, d, h = 0, mi = 0) {
  const local = Date.UTC(y, m - 1, d, h, mi);
  const off = (ms) => { const [Y, M, D, H, I] = localDay(ms, tz, true); return Date.UTC(Y, M - 1, D, H, I) - Math.floor(ms / 60e3) * 60e3; };
  return local - off(local - off(local));
}
