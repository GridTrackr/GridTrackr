// What we cover. Shared by both pages.
import { OFF } from '/js/off.js';

export const get = (url, init) => fetch(url, init).then((r) => { if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); });
export const cov = await get('/data/coverage.json', { cache: 'no-cache' });
for (const id of OFF) delete cov.countries[id];
export const countries = cov.countries;
export const zonesOf = (id) => countries[id]?.zones || [];
// What a zone is called on the page: by its market code (DK1, DK2), or by name where codes say little.
export const zoneName = (k) => ({ 'GB-GBN': 'GB', 'GB-NIR': 'NI' }[k] || (/^(US|BR|NZ|CA|MX)-/.test(k) ? cov.zones[k].name : k.replace(/^AU-(.+?)1?$/, '$1')));
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const small = () => innerWidth <= 860;
