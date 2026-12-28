// GridTrackr Worker: serves the static site from ./public and a small data API.
//   GET /api/zones               every live zone with its country and name
//   GET /api/power?zone=DK1      generation by fuel type and load for one zone, last 48 hours, finest resolution
//   GET /api/power?country=DK    the country total: the sum of that country's own zones (same as the zone if it has one)
//   &from=2026-12-01T00:00Z&to=2026-12-08T00:00Z   that period instead of the last 48 hours; whole hours, up to 8 days
//   net_import, where the operator measures its borders: MW from neighbours, below zero when more goes out than comes in
//   flows, for some of those: the same per neighbour
//   &daily=1                     totals per day in MWh, up to 400 days, for the US regions (US-TEX and so on)
// Every 5 minutes (cron trigger) the Worker also collects AEMO's newest Australian files and Taipower's current figures into KV (binding GT),
// every 10 minutes those of Romania, Moldova, Lithuania, Croatia and Bosnia, and every half hour those of the French islands, Italy's (from Terna, once its key is set)
// and Britain's local solar and wind. Live figures for Sweden, Norway, Brazil and New Zealand every 10 minutes (live.js), and the newest hours of the
// Norwegian and Swedish zones and Belgium from ENTSO-E every 5 (entsoe.js).
import { getPower, getCountry, getDaily, collectAU, collectWA, collectTW, collectEU, collectIT, collectGB, collectLK, collectDK, collectLive, ZONES, zonesOf } from './sources.js';
import { collectEntsoe, checkEntsoe } from './entsoe.js';
import { OFF } from '../public/js/off.js';

const CACHE_SECONDS = 300;
const EDITION = 14; // raise it when figures are corrected, so that no answer stored before that is served again
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', ...extra },
});
const zoneList = () => Object.entries(ZONES).map(([zone, z]) => ({ zone, country: z.country, name: z.name }));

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
    ctx.waitUntil(Promise.all([collectAU, collectWA, collectTW, collectEU, collectIT, collectGB, collectLK, collectDK, collectLive, collectEntsoe, checkEntsoe].map((f) => f(env, OFF).catch((e) => console.error(f.name, e.message)))));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/zones') return json({ zones: zoneList() }, 200, { 'cache-control': 'public, max-age=3600' });
    if (url.pathname === '/api/power') {
      const zone = url.searchParams.get('zone')?.toUpperCase();
      const country = !zone && url.searchParams.get('country')?.toUpperCase();
      if (zone ? !ZONES[zone] : !(country && zonesOf(country).length)) return json({ error: 'No live power data for this zone or country yet', zones: zoneList() }, 404);
      const daily = url.searchParams.get('daily') === '1';
      const period = periodOf(url.searchParams, daily ? 400 : 8);
      if (daily && !(zone && period)) return json({ error: 'daily=1 needs a zone, from and to' }, 400);
      if (typeof period === 'string') return json({ error: period }, 400);
      const q = (zone ? `zone=${zone}` : `country=${country}`) + (period ? `&from=${period.from}&to=${period.to}` : '') + (daily ? '&daily=1' : '');
      const keep = period && period.to < Date.now() - 3 * 24 * HOUR ? 86400 : CACHE_SECONDS; // older data hardly changes
      const key = new Request(`${url.origin}/api/power?${q}&edition=${EDITION}`);
      const staleKey = new Request(`${url.origin}/api/power?${q}&edition=${EDITION}&last-good=1`);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      const fresh = (async () => {
        const data = daily ? await getDaily(zone, env, period) : zone ? await getPower(zone, env, period) : await getCountry(country, env, period);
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
      const old = await cache.match(staleKey);
      if (old && Date.now() - Number(old.headers.get('x-at')) < 30 * 60e3) {
        return new Response(old.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-refreshing', 'cache-control': 'no-store', 'x-refreshing': '1' } });
      }
      // A source that is slow or limits us: after 5 seconds serve the last good copy (up to a day old), marked as stale.
      let reason = 'the source is slow to answer';
      const slow = new Promise((ok) => setTimeout(ok, 5000));
      const first = await Promise.race([fresh.catch((e) => { reason = e.message; }), slow]);
      if (first) return first;
      if (old) {
        const data = await old.json();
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
