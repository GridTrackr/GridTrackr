// What we cover. Shared by both pages.
export const get = (url, init) => fetch(url, init).then((r) => { if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); });
export const cov = await get('/data/coverage.json', { cache: 'no-cache' });
export const countries = Object.fromEntries(Object.entries(cov.countries).filter(([id]) => id !== 'LU')); // Germany and Luxembourg are one zone
export const zonesOf = (id) => countries[id]?.zones || [];
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const small = () => innerWidth <= 860;
