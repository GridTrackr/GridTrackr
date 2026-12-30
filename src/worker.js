// GridTrackr Worker: serves the static site from ./public and a small data API.
//   GET /api/zones               every live zone with its country and name
//   GET /api/power?zone=DK1      generation by fuel type and load for one zone, last 48 hours, finest resolution
//   GET /api/power?country=DK    the country total: the sum of that country's own zones (same as the zone if it has one)
//   &from=2026-12-01T00:00Z&to=2026-12-08T00:00Z   that period instead of the last 48 hours; whole hours, up to 8 days
//   GET /api/power?country=KE    places that publish days, months or quarters only (they have a "step" in /api/zones): all there is, or &from=…&to=… for a part;
//                                where only the split by fuel is quarterly, it is in "by_quarter" beside the monthly totals
//   &monthly=1                   generation by fuel and load per month, in MWh, for places with live load only ("monthly": true in /api/zones: Serbia, Montenegro, Portugal)
//   &daily=1                     one figure per calendar day (average MW) as far back as there is, or &from=2026-01-01&to=2027-01-01 for a part
//   &measured=1                  figures as published only. Otherwise mixed figures ("thermal", "rest") are shared out over their fuels, as on the map: est names the
//                                fuels that are estimated this way, est_sources where the shares are from, est_method the GWh
//                                behind the shares (or, for readings a source has not sent in full yet, the estimated part itself under forecast), enough to work every estimate out again, and measured the published figures they replace
//                                Italy's load has mw_without_own_use beside mw: the load without the power producers use on site
//   &daily=eia                   the US regions' daily totals in MWh straight from EIA, for scripts/history.py; needs from and to, up to 400 days
//   GET /api/capacity            installed capacity in MW by fuel, of every country and of the zones that have figures; "missing" names the places without one
//   GET /api/capacity?country=DE one place; ?zone=US-TEX for a zone
//   GET /api/grid                the countries whose transmission grid we have (220 kV and up, OpenStreetMap). A dataset of its own, under the ODbL: its answers must keep that licence and credit
//   GET /api/grid?country=NO     that grid as GeoJSON: AC lines, DC links and substations, as on the map; &min_kv=380 for the highest voltages only
// Every 5 minutes (cron trigger) the Worker also collects AEMO's newest Australian files and Taipower's current figures into KV (binding GT),
// every 10 minutes those of Romania, Lithuania, Croatia, Bosnia, Mexico and Puerto Rico, and every half hour those of the French islands, Italy's (from Terna, once its key is set)
// and Britain's local solar and wind. Live figures for Sweden, Norway, Brazil and New Zealand every 10 minutes (live.js), and the newest hours of the
// Norwegian and Swedish zones and Belgium from ENTSO-E every 5, and Italy's market zones every 15 (entsoe.js). Every answer says under includes what its figures take in and leave out (includes.js). European places also get load_forecast, the day-ahead forecast of their load.
import { getPower, getCountry, getDaily, collectAU, collectWA, collectTW, collectEU, collectIT, collectGB, collectLK, collectDK, collectLive, ZONES, zonesOf } from './sources.js';
import { collectEntsoe, collectForecast, collectItaly, checkEntsoe } from './entsoe.js';
import { OFF } from '../public/js/off.js';
import { includes } from './includes.js';
import { nameFuel, mixed, sole, apart, spread, joinDays, dayOf } from '../public/js/fuels.js';
import { capacityOf } from '../public/js/capacity.js';
import { network } from '../public/js/network.js';

const CACHE_SECONDS = 300;
const EDITION = 28; // raise it when figures are corrected, so that no answer stored before that is served again
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', ...extra },
});
const asset = async (env, origin, path) => { const r = await env.ASSETS.fetch(new Request(`${origin}${path}`)); return r.ok ? r.json() : null; };
// Without the readings that a source's reader had to estimate a part of: a total that lacks that part would be wrong, so the whole reading goes.
function published(d) {
  const guessed = (list) => new Set(list.flatMap((m) => (m.forecast ? m.forecast.t.filter((_, i) => m.forecast.mw[i] > 0) : []))), { est, est_method, estBy, ...out } = d;
  const keep = (t, off) => t.map((_, i) => i).filter((i) => !off.has(t[i]));
  if (est_method) { const k = keep(d.t, guessed(est_method)); out.t = k.map((i) => d.t[i]); out.series = Object.fromEntries(Object.entries(d.series).map(([f, v]) => [f, k.map((i) => v[i])])); }
  if (d.load?.est_method) { const { est: _, est_method: m, ...l } = d.load, k = keep(l.t, guessed([m])); out.load = { ...l, t: k.map((i) => l.t[i]), mw: k.map((i) => l.mw[i]) }; }
  return out;
}
// The same step the map takes: mixed figures shared out over their fuels (public/js/fuels.js), and every fuel by the name it has there.
async function shown(as, id, params, env, origin) {
  const d = apart(sole(params.get('measured') === '1' ? published(as) : as, id), id);
  const known = d.series && params.get('measured') !== '1' && mixed(d, id) && (await asset(env, origin, '/data/fuels.json'));
  const out = known ? spread(d, id, known, (t) => t) : d;
  const what = out.series && includes(id);
  return out.series ? { ...out, ...(what && { includes: what }), fuels: Object.fromEntries(Object.keys(out.series).map((f, _, all) => [f, f === 'total' && all.length > 1 ? 'Not split by fuel' : nameFuel(id, f, out.est?.includes(f))])) } : out;
}
// Everyone behind a zone's or country's figures, as one source.
function sourceOf(cov, zs, load) {
  const keys = zs.flatMap((z) => cov.zones[z].data).filter((r) => (r[0] === 'Load') === load || (load && !r[0].startsWith('Generation'))).map((r) => r[2]);
  const all = [...new Map([...new Set(keys)].map((k) => cov.sources[k]).map((s) => [s.name, s])).values()], one = (pick, by) => [...new Set(all.map(pick))].join(by);
  return all.length ? { name: one((s) => s.name, ' + '), url: all[0].url, licence: one((s) => s.licence || 'No licence stated by the source', ' + '), credit: one((s) => s.credit || s.name, ', ') } : undefined;
}
// Days, from the files that scripts/history.py makes: what the map shows for a month, a year or all years.
async function dailyOf(zone, country, params, env, origin) {
  const cov = await asset(env, origin, '/data/coverage.json'), c = cov.countries[country], id = zone || country;
  if (zone && !cov.zones[zone]) return { status: 404, error: 'No such zone' };
  if (country && c?.apart) return { status: 404, error: `There is no total for ${c.name}: ask for one of its zones` };
  const zs = country && !c?.whole ? c?.zones || [] : [id], files = await Promise.all(zs.map((z) => asset(env, origin, `/data/history/${z}.json`)));
  if (!files.length || files.some((f) => !f)) return { status: 404, error: 'No daily figures for this zone or country yet' };
  const day = (k, none) => (params.has(k) ? Math.floor(dayOf(params.get(k))) : none), from = day('from', -Infinity), to = day('to', Infinity);
  if (!(to > from)) return { status: 400, error: 'from and to must be days such as 2026-12-01' };
  const d = joinDays(files, from, to), name = (k) => new Date(k * 864e5).toISOString().slice(0, 10), round = (v) => v.map((x) => (x == null ? null : Math.round(x * 10) / 10)), members = country && c.whole && !cov.zones[id] ? c.zones : zs;
  return { zone: zone || null, country: zone ? zone.split('-')[0].replace(/\d+$/, '') : country, name: zone ? cov.zones[zone].name : c.name, ...(country && zs.length > 1 && { aggregated: true, zones: zs }), unit: 'MW', resolution: 'P1D', source: (Object.keys(d.series).length && sourceOf(cov, members, false)) || sourceOf(cov, members, true),
    note: 'Average MW over each calendar day, in local time.', t: d.t.map(name), series: Object.fromEntries(Object.entries(d.series).map(([f, v]) => [f, round(v)])), load: d.load.t.length ? { resolution: 'P1D', unit: 'MW', source: sourceOf(cov, members, true), t: d.load.t.map(name), mw: round(d.load.mw) } : null };
}
async function places(env, origin) {
  const cov = await asset(env, origin, '/data/coverage.json');
  const daily = Object.entries(cov.countries).filter(([id]) => !OFF.includes(id)).flatMap(([id, c]) => (c.step ? [] : c.zones || []).filter((z) => !ZONES[z] && cov.zones[z].data.length).map((z) => ({ zone: z, country: id, name: cov.zones[z].name, step: 'day' })));
  return [...zoneList().filter((z) => !z.zone.startsWith('IT-') || cov.zones[z.zone]).map((z) => (cov.countries[z.zone]?.monthly ? { ...z, monthly: true } : z)), ...Object.entries(cov.countries).filter(([id, c]) => c.step && !OFF.includes(id)).map(([id, c]) => ({ zone: id, country: id, name: c.name, step: c.step })), ...daily];
}
async function capacities(params, env, origin) {
  const [file, cov] = await Promise.all(['/data/capacity.json', '/data/coverage.json'].map((p) => asset(env, origin, p)));
  const live = ([id]) => !OFF.includes(id.split('-')[0]), one = (id, name) => ({ ...(cov.countries[id] ? { country: id } : { zone: id, country: id.split('-')[0] }), name, ...capacityOf(file, id) });
  const names = Object.fromEntries([...Object.entries(cov.countries), ...Object.entries(cov.zones).filter(([id]) => !cov.countries[id])].filter(live).map(([id, x]) => [id, x.name]));
  const id = (params.get('zone') || params.get('country'))?.toUpperCase();
  if (!id) return { updated: file.updated, unit: 'MW', capacity: Object.keys(names).filter((k) => file.places[k]).map((k) => one(k, names[k])), missing: Object.keys(names).filter((k) => !file.places[k]) };
  if (!names[id]) return { status: 404, error: 'No such zone or country' };
  return file.places[id] ? one(id, names[id]) : { status: 404, error: `Data missing: no installed capacity for ${names[id]} yet` };
}
async function grid(params, env, origin) {
  const g = await asset(env, origin, '/data/grid.json'), id = params.get('country')?.toUpperCase(), from = Number(params.get('min_kv') || 0);
  const { name, source, as_of } = g, about = { name, licence: source.licence, licence_url: source.licence_url, credit: source.credit, source, as_of, note: 'Lines simplified to within 40 m. A null among a line\'s substations is where lines meet or branch.' };
  if (!id) return { ...about, countries: g.countries };
  if (!g.countries.includes(id)) return { status: 404, error: 'No grid data for this country', countries: g.countries };
  if (!(from >= 0)) return { status: 400, error: 'min_kv must be a number' };
  return { ...about, country: id, ...network(g, { country: id, from }) };
}
const zoneList = () => Object.entries(ZONES).map(([zone, z]) => ({ zone, country: z.country, name: z.name }));

// Places whose sources publish only daily, monthly or quarterly figures: files made by scripts/slow.py. Days are average MW, longer steps are MWh.
async function slowPlace(id, params, env, origin) {
  const read = (path) => asset(env, origin, path);
  const cov = await read('/data/coverage.json'), known = cov?.countries[id], place = known?.monthly ? { ...known, step: 'month' } : known; // monthly: beside live load
  if (!place?.step || OFF.includes(id)) return null;
  const f = await read(`/data/${place.step === 'day' ? 'history' : 'monthly'}/${id}.json`);
  if (!f) return null;
  const [y, m = '1', d = '1'] = f.first.split('-'), n = (Object.values(f.series)[0] || f.load).length, p2 = (x) => String(x).padStart(2, '0');
  const at = (i) => { // the i-th day, month or quarter, named as 2026-01-31, 2026-01 or 2026-Q1
    if (place.step === 'day') return new Date(Date.UTC(+y, m - 1, +d + i)).toISOString().slice(0, 10);
    const k = Number(y) * 12 + (place.step === 'quarter' ? (Number(m.slice(1)) - 1 + i) * 3 : Number(m) - 1 + i);
    return place.step === 'quarter' ? `${Math.floor(k / 12)}-Q${(k % 12) / 3 + 1}` : `${Math.floor(k / 12)}-${p2((k % 12) + 1)}`;
  };
  const start = (t) => Date.parse(t.includes('Q') ? `${t.slice(0, 4)}-${p2((t.at(-1) - 1) * 3 + 1)}-01` : t), from = Date.parse(params.get('from') || '1900-01-01'), to = Date.parse(params.get('to') || '2100-01-01');
  if (!(to > from)) return { error: 'from and to must be times such as 2026-12-01T00:00Z' };
  const all = Array.from({ length: n }, (_, i) => i).filter((i) => start(at(i)) >= from && start(at(i)) < to), cols = Object.values(f.series), unit = place.step === 'day' ? 'MW' : 'MWh';
  const g = all.filter((i) => cols.some((v) => v[i] != null)), l = all.filter((i) => f.load?.[i] != null), src = (what) => [...new Set(cov.zones[id].data.filter((r) => (!place.monthly || r[1] === 'monthly') && (r[0] === 'Load') === (what === 'load')).map((r) => r[2]))].map((k) => cov.sources[k])[0];
  const Q = f.quarters, k0 = Q && Number(Q.first.slice(0, 4)) * 4 + Number(Q.first.at(-1)) - 1, named = (i) => `${Math.floor((k0 + i) / 4)}-Q${((k0 + i) % 4) + 1}`;
  // Quarters without a split have the sum of their months, as "total".
  const m0 = Number(y) * 12 + Number(m) - 1, months = (i) => f.series.total?.slice((k0 + i) * 3 - m0, (k0 + i) * 3 - m0 + 3) || [], has = (i) => Object.values(Q.series).some((v) => v[i] != null);
  const sum = (i) => { const v = (k0 + i) * 3 >= m0 ? months(i) : []; return v.length === 3 && v.every((x) => x != null) ? v.reduce((s, x) => s + x, 0) : null; }, i0 = Q ? Math.ceil(m0 / 3) - k0 : 0;
  const kept = Q ? Array.from({ length: Math.ceil((m0 + n) / 3) - k0 - i0 }, (_, i) => i0 + i).filter((i) => start(named(i)) >= from && start(named(i)) < to && (has(i) || sum(i) != null)) : [];
  const parts = kept.length ? [...Object.entries(Q.series).map(([k, v]) => [k, kept.map((i) => v[i] ?? null)]), ['total', kept.map((i) => (has(i) ? null : sum(i)))]].filter(([, v]) => v.some((x) => x != null)) : [];
  const source = (s) => s && { name: s.name, url: s.url, licence: s.licence || 'No licence stated by the source', credit: s.credit || s.name };
  return { country: id, name: place.name, resolution: { day: 'P1D', month: 'P1M', quarter: 'P3M' }[place.step], unit, source: source(src('generation') || src('load')), note: [...new Set([src('generation'), src('load')].map((s) => s?.caveat).filter(Boolean))].join(' '),
    t: (g.length ? g : l).map(at), series: Object.fromEntries(Object.entries(f.series).map(([k, v]) => [k, g.map((i) => v[i])])),
    ...(kept.length && { by_quarter: { resolution: 'P3M', unit, t: kept.map(named), series: Object.fromEntries(parts), fuels: Object.fromEntries(parts.map(([k]) => [k, k === 'total' ? 'Not split by fuel' : nameFuel(id, k)])) } }), load: l.length ? { unit, source: source(src('load') || src('generation')), t: l.map(at), [unit.toLowerCase()]: l.map((i) => f.load[i]) } : null };
}

const EARLIEST = Date.UTC(2015, 0, 1), HOUR = 3600e3;
// Reads from/to. Returns undefined when neither is given, or an error text.
function periodOf(params, days) {
  if (!params.has('from') && !params.has('to')) return undefined;
  const from = Date.parse(params.get('from')), to = Date.parse(params.get('to'));
  if (!(from >= EARLIEST && to > from && from < Date.now())) return 'from and to must be times such as 2026-12-01T00:00Z, since 2015';
  if (from % HOUR || to % HOUR) return 'from and to must be whole hours';
  if (to - from > days * 24 * HOUR) return `At most ${days} days per request`;
  return { from, to };
}

export default {
  async scheduled(event, env, ctx) {
    if (!env.GT) return;
    // One source being down must not stop the others.
    ctx.waitUntil(Promise.all([collectAU, collectWA, collectTW, collectEU, collectIT, collectGB, collectLK, collectDK, collectLive, collectEntsoe, collectForecast, collectItaly, checkEntsoe].map((f) => f(env, OFF).catch((e) => console.error(f.name, e.message)))));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/zones') return json({ zones: await places(env, url.origin) }, 200, { 'cache-control': 'public, max-age=3600' });
    if (url.pathname === '/api/capacity') {
      const { status = 200, ...data } = await capacities(url.searchParams, env, url.origin);
      return json(data, status, { 'cache-control': 'public, max-age=3600' });
    }
    if (url.pathname === '/api/grid') {
      const { status = 200, ...data } = await grid(url.searchParams, env, url.origin);
      return json(data, status, { 'cache-control': 'public, max-age=86400' });
    }
    if (url.pathname === '/api/power') {
      const zone = url.searchParams.get('zone')?.toUpperCase();
      const country = !zone && url.searchParams.get('country')?.toUpperCase();
      if (!ZONES[zone || country] || url.searchParams.get('monthly') === '1') { // a place without live figures, or its months
        const data = await slowPlace(zone || country, url.searchParams, env, url.origin);
        if (data) return json(await shown(data, zone || country, url.searchParams, env, url.origin), data.error ? 400 : 200, { 'cache-control': 'public, max-age=3600' });
      }
      const old = zone && !ZONES[zone] && !OFF.includes(zone.split('-')[0]) && (await dailyOf(zone, '', url.searchParams, env, url.origin)); // a zone with days but no live figures, such as Saskatchewan
      if (old?.t) return json(await shown(old, zone, url.searchParams, env, url.origin), 200, { 'cache-control': 'public, max-age=3600' });
      if (zone ? !ZONES[zone] : !(country && zonesOf(country).length)) return json({ error: 'No live power data for this zone or country yet', zones: zoneList() }, 404);
      if (url.searchParams.get('daily') === '1') {
        const { status = 200, ...data } = await dailyOf(zone, country, url.searchParams, env, url.origin);
        return json(await shown(data, zone || country, url.searchParams, env, url.origin), status, { 'cache-control': `public, max-age=${status === 200 ? 3600 : 60}` });
      }
      const daily = url.searchParams.get('daily') === 'eia', bare = url.searchParams.get('measured') === '1';
      const period = periodOf(url.searchParams, daily ? 400 : 8);
      if (daily && !(zone && period)) return json({ error: 'daily=eia needs a zone, from and to' }, 400);
      if (typeof period === 'string') return json({ error: period }, 400);
      const q = (zone ? `zone=${zone}` : `country=${country}`) + (period ? `&from=${period.from}&to=${period.to}` : '') + (daily ? '&daily=eia' : '') + (bare ? '&measured=1' : '');
      const keep = period && period.to < Date.now() - 3 * 24 * HOUR ? 86400 : CACHE_SECONDS; // older data hardly changes
      const key = new Request(`${url.origin}/api/power?${q}&edition=${EDITION}`);
      const staleKey = new Request(`${url.origin}/api/power?${q}&edition=${EDITION}&last-good=1`);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      const fresh = (async () => {
        const data = await shown(daily ? await getDaily(zone, env, period) : zone ? await getPower(zone, env, period) : await getCountry(country, env, period), zone || country, url.searchParams, env, url.origin);
        if (!data.t?.length) return json(data, 200, { 'cache-control': 'no-store' }); // nothing yet: ask again next time
        const res = json(data, 200, { 'cache-control': `public, max-age=${keep}` });
        await Promise.all([
          cache.put(key, res.clone()),
          cache.put(staleKey, json(data, 200, { 'cache-control': 'public, max-age=86400', 'x-at': String(Date.now()) })),
        ]);
        return res;
      })();
      ctx.waitUntil(fresh.catch(() => {})); // finishes in the background when the last good copy is served first
      // A copy from the last half hour is served at once; x-refreshing tells the page to ask again shortly.
      const last = await cache.match(staleKey);
      if (last && Date.now() - Number(last.headers.get('x-at')) < 30 * 60e3) {
        return new Response(last.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-refreshing', 'cache-control': 'no-store', 'x-refreshing': '1' } });
      }
      // A source that is slow or limits us: after 5 seconds serve the last good copy (up to a day old), marked as stale.
      let reason = 'the source is slow to answer';
      const slow = new Promise((ok) => setTimeout(ok, 5000));
      const first = await Promise.race([fresh.catch((e) => { reason = e.message; }), slow]);
      if (first) return first;
      if (last) {
        const data = await last.json();
        return json({ ...data, stale: true, stale_reason: reason }, 200, { 'cache-control': 'public, max-age=60' });
      }
      try { return await fresh; } catch (e) {
        return json({ error: e.message }, e.status || 502, { 'cache-control': 'no-store' });
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
