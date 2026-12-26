// Australia (NEM): 5-minute generation by fuel and demand per region, from AEMO's NEMWEB files.
// AEMO publishes one small zip per 5-minute interval, so the data is collected into a rolling store
// (a few intervals per run, newest first) instead of being fetched when someone opens the page.
//   Dispatch_SCADA      output of every plant unit (DUID), MW
//   DispatchIS_Reports  REGIONSUM: TOTALDEMAND per region (operational demand, excludes rooftop solar)
// NEMWEB times are market time (AEST, UTC+10 all year) and mark the END of the interval.
import { DUIDS } from './aemo-duids.js';

export const REGIONS = { NSW1: 'New South Wales', QLD1: 'Queensland', VIC1: 'Victoria', SA1: 'South Australia', TAS1: 'Tasmania' };
const NEMWEB = 'https://nemweb.com.au/Reports/Current';
const FOLDERS = { g: ['Dispatch_SCADA', 'PUBLIC_DISPATCHSCADA'], d: ['DispatchIS_Reports', 'PUBLIC_DISPATCHIS'] };
const KEEP = 48 * 3600e3;

// '202612252115' (AEST, interval end) -> UTC ms of the interval start
const startMs = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)) - 10 * 3600e3 - 5 * 60e3;

// The first file inside a zip, as text. NEMWEB zips hold one CSV.
async function unzipText(buf) {
  const b = new Uint8Array(buf);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0, true) !== 0x04034b50) throw new Error('NEMWEB file is not a zip');
  const method = v.getUint16(8, true);
  let size = v.getUint32(18, true);
  const start = 30 + v.getUint16(26, true) + v.getUint16(28, true);
  if (v.getUint16(6, true) & 8 || !size) { // size only in the central directory
    let e = b.length - 22; while (e > 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    size = v.getUint32(v.getUint32(e + 16, true) + 20, true);
  }
  const data = b.subarray(start, start + size);
  if (method === 0) return new TextDecoder().decode(data);
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

// File names in a NEMWEB folder listing, by interval timestamp (latest file wins if AEMO republished).
function names(html, prefix) {
  const out = new Map();
  for (const m of html.matchAll(new RegExp(`${prefix}_(\\d{12})_(\\d+)\\.zip`, 'g'))) out.set(m[1], m[0]);
  return out;
}

function parseScada(text) {
  const g = {};
  for (const line of text.split('\n')) {
    if (!line.startsWith('D,DISPATCH,UNIT_SCADA')) continue;
    const p = line.split(',');
    const u = DUIDS[p[5]]; if (!u) continue;
    const [region, fuel] = u;
    const r = g[region] || (g[region] = {});
    r[fuel] = Math.round(((r[fuel] || 0) + Number(p[6])) * 10) / 10;
  }
  return g;
}
function parseDemand(text) {
  const d = {};
  for (const line of text.split('\n')) {
    if (!line.startsWith('D,DISPATCH,REGIONSUM')) continue;
    const p = line.split(','); // ...,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND
    if (p[8] === '0') d[p[6]] = Number(p[9]);
  }
  return d;
}

// Add missing intervals to the store, newest first, at most `max` per kind (each costs one request).
// state: { iv: { [startMs]: { g?: {region: {fuel: MW}}, d?: {region: MW} } } }
export async function collect(state, get, max = 8) {
  state = state && state.iv ? state : { iv: {} };
  const now = Date.now();
  for (const k of Object.keys(state.iv)) if (now - +k > KEEP + 3600e3) delete state.iv[k];
  const [lg, ld] = await Promise.all([get(`${NEMWEB}/${FOLDERS.g[0]}/`, 'text'), get(`${NEMWEB}/${FOLDERS.d[0]}/`, 'text')]);
  const todo = [];
  for (const [kind, html] of [['g', lg], ['d', ld]]) {
    const files = [...names(html, FOLDERS[kind][1])].filter(([ts]) => now - startMs(ts) <= KEEP).sort((a, b) => (a[0] < b[0] ? 1 : -1));
    let n = 0;
    for (const [ts, file] of files) {
      if (n >= max) break;
      if (state.iv[startMs(ts)]?.[kind]) continue;
      todo.push([kind, ts, `${NEMWEB}/${FOLDERS[kind][0]}/${file}`]); n++;
    }
  }
  await Promise.all(todo.map(async ([kind, ts, url]) => {
    try {
      const text = await unzipText(await get(url, 'bytes'));
      const k = startMs(ts);
      (state.iv[k] || (state.iv[k] = {}))[kind] = kind === 'g' ? parseScada(text) : parseDemand(text);
    } catch { /* skipped this run, tried again next run */ }
  }));
  state.updated = new Date(now).toISOString();
  return { state, added: todo.length };
}

// Rows for one region in the shape sources.js builds from: [ms, fuel, MW] and [ms, MW].
export function regionRows(state, region, since) {
  const rows = [], lrows = [];
  for (const [k, o] of Object.entries(state?.iv || {})) {
    const ms = +k; if (ms < since) continue;
    if (o.g?.[region]) for (const [f, v] of Object.entries(o.g[region])) rows.push([ms, f, v]);
    if (o.d?.[region] !== undefined) lrows.push([ms, o.d[region]]);
  }
  return { rows, lrows };
}
