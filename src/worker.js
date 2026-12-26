// GridTrackr Worker: serves the static site from ./public and a small data API.
//   GET /api/zones               every live zone with its country and name
//   GET /api/power?zone=DK1      generation by fuel type and load for one zone, last 48 hours, finest resolution
//   GET /api/power?country=DK    the country total: the sum of that country's own zones (same as the zone if it has one)
// Every 5 minutes (cron trigger) the Worker also collects AEMO's newest Australian files into KV (binding GT).
import { getPower, getCountry, collectAU, ZONES, zonesOf } from './sources.js';

const CACHE_SECONDS = 300;
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', ...extra },
});
const zoneList = () => Object.entries(ZONES).map(([zone, z]) => ({ zone, country: z.country, name: z.name }));

export default {
  async scheduled(event, env, ctx) {
    if (env.GT) ctx.waitUntil(collectAU(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/zones') return json({ zones: zoneList() }, 200, { 'cache-control': 'public, max-age=3600' });
    if (url.pathname === '/api/power') {
      const zone = url.searchParams.get('zone')?.toUpperCase();
      const country = !zone && url.searchParams.get('country')?.toUpperCase();
      if (zone ? !ZONES[zone] : !(country && zonesOf(country).length)) return json({ error: 'No live power data for this zone or country yet', zones: zoneList() }, 404);
      const q = zone ? `zone=${zone}` : `country=${country}`;
      const key = new Request(`${url.origin}/api/power?${q}`);
      const staleKey = new Request(`${url.origin}/api/power?${q}&last-good=1`);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        const data = zone ? await getPower(zone, env) : await getCountry(country, env);
        const body = JSON.stringify(data);
        const res = json(data, 200, { 'cache-control': `public, max-age=${CACHE_SECONDS}` });
        ctx.waitUntil(Promise.all([
          cache.put(key, res.clone()),
          cache.put(staleKey, new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=86400' } })),
        ]));
        return res;
      } catch (e) {
        // The source failed or throttled us: serve the last good copy (up to a day old), marked as stale.
        const old = await cache.match(staleKey);
        if (old) {
          const data = await old.json();
          return json({ ...data, stale: true, stale_reason: e.message }, 200, { 'cache-control': 'public, max-age=60' });
        }
        return json({ error: e.message }, e.status || 502, { 'cache-control': 'no-store' });
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
