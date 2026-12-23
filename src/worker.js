// GridTrackr Worker: serves the static site from ./public and a small data API.
//   GET /api/power?country=DE   generation by fuel type and load, last 48 hours, finest resolution
import { getGeneration, SOURCES } from './sources.js';

const CACHE_SECONDS = 300;
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', ...extra },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/power') {
      const country = (url.searchParams.get('country') || '').toUpperCase();
      if (!SOURCES[country]) return json({ error: 'No live power data for this country yet', countries: Object.keys(SOURCES) }, 404);
      const key = new Request(`${url.origin}/api/power?country=${country}`);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      try {
        const data = await getGeneration(country, env);
        const res = json(data, 200, { 'cache-control': `public, max-age=${CACHE_SECONDS}` });
        ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (e) {
        return json({ error: e.message }, e.status || 502, { 'cache-control': 'no-store' });
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
