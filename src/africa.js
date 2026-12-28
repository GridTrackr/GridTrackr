// Nigeria: read straight from the grid operator's page when asked for.
import { HOUR, fetchOk, build } from './common.js';
import { daysOf } from './asia.js';

/* ---------------- Nigeria: NISO, a reading an hour by plant, within the hour, since 2019 ---------------- */
// The page is a form: it is opened once, and then asked for each day. Every plant that is not hydro burns gas. scripts/history.py reads this list too.
const HYDRO = /HYDRO|KAINJI|JEBBA|SHIRORO|ZUNGERU|DADINKOWA/;
const URL_NG = 'https://niggrid.org/GenerationProfile2';
export async function ng({ since, until }) {
  const page = await fetchOk(URL_NG), cookie = (page.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  const form = Object.fromEntries([...(await page.text()).matchAll(/<input type="hidden" name="([^"]+)"[^>]*?value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')])), rows = [];
  await Promise.all(daysOf({ since, until }, HOUR).map(async (d) => {
    const body = new URLSearchParams({ ...form, 'ctl00$MainContent$txtReadingDate': d.replaceAll('-', '/'), 'ctl00$MainContent$btnGetReadings': 'Get Generation' }).toString();
    const s = await (await fetchOk(URL_NG, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie && { cookie }) } })).text();
    const plants = [...s.matchAll(/<tr[^]*?<\/tr>/g)].map(([r]) => [...r.matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, '').trim())).filter((c) => c.length > 25 && c[1])
      .map(([, name, ...v]) => [HYDRO.test(name.toUpperCase()) ? 'hydro' : 'gas', v.slice(0, 24).map((x) => Math.max(0, Number(x.replace(/,/g, '')) || 0))]);
    for (let h = 0; h < 24; h++) {
      const ms = Date.parse(`${d}T00:00Z`) + (h - 1) * HOUR;
      if (ms < since || ms >= until || !plants.some(([, v]) => v[h] > 0)) continue; // still to come, or never filled in
      // A large plant that is suddenly at nothing in the newest hour has most likely not reported yet.
      if (h && ms > Date.now() - 2 * HOUR && plants.some(([, v]) => v[h - 1] > 100 && !v[h])) continue;
      for (const [f, v] of plants) rows.push([ms, f, v[h]]);
    }
  }));
  return build(rows, {
    resolution: 'PT1H', source: { name: 'NISO (Nigeria)', url: URL_NG, licence: 'No licence stated by the source', credit: 'Nigerian Independent System Operator' },
    note: 'Sum of the plants on the grid. A plant that has not reported counts as zero.',
  });
}
