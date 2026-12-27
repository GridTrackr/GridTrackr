// Australia (NEM): 5-minute generation by fuel and demand per region, from AEMO's NEMWEB files.
// AEMO publishes one small zip per 5-minute interval, so the data is collected into a rolling store
// (a few intervals per run, newest first) instead of being fetched when someone opens the page.
//   Dispatch_SCADA      output of every plant unit (DUID), MW
//   DispatchIS_Reports  REGIONSUM: TOTALDEMAND per region (operational demand, excludes rooftop solar)
//   ROOFTOP_PV          rooftop solar per region and half hour, some 20 minutes later; it is added to solar and to demand.
//                       AEMO's own forecast stands in until then.
// NEMWEB times are market time (AEST, UTC+10 all year) and mark the END of the interval.
import { DUIDS } from './aemo-duids.js';

export const REGIONS = { NSW1: 'New South Wales', QLD1: 'Queensland', VIC1: 'Victoria', SA1: 'South Australia', TAS1: 'Tasmania' };
const NEMWEB = 'https://nemweb.com.au/Reports/Current';
const FOLDERS = { g: ['Dispatch_SCADA', 'PUBLIC_DISPATCHSCADA'], d: ['DispatchIS_Reports', 'PUBLIC_DISPATCHIS'] };
const KEEP = 48 * 3600e3;

// '202612252115' (AEST, interval end) -> UTC ms of the interval start
const startMs = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)) - 10 * 3600e3 - 5 * 60e3;

// The first file inside a zip, as text. AEMO's zips hold one file.
export async function unzipText(buf) {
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
  if (size === 0xffffffff) for (let p = 30 + v.getUint16(26, true); p < start; p += 4 + v.getUint16(p + 2, true)) { // zip64 (the Western Australian files): the real size is in an extra field
    if (v.getUint16(p, true) === 1) size = Number(v.getBigUint64(p + 12, true));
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

// Rooftop solar per half hour: { region: MW } by start of the half hour.
function parseRoof(text, at, value) {
  const by = {};
  let head = null;
  for (const line of text.split('\n')) {
    const c = line.split(',').map((x) => x.replace(/"/g, ''));
    if (c[0] === 'I') head = [at, 'REGIONID', value].map((k) => c.indexOf(k));
    if (c[0] !== 'D') continue;
    const [t, r, mw] = head.map((i) => c[i]);
    if (REGIONS[r] && mw !== '') (by[startMs(t.replace(/\D/g, '')) - 25 * 60e3] ||= {})[r] = Number(mw);
  }
  return by;
}
async function rooftop(state, get, now, max) {
  const latest = (html, kind) => [...new Set([...html.matchAll(new RegExp(`PUBLIC_ROOFTOP_PV_${kind}_(\\d{12})\\d*_\\d+\\.zip`, 'g'))].map((m) => m[0]))].sort().reverse();
  const base = `${NEMWEB}/ROOFTOP_PV`, half = 30 * 60e3;
  state.roof ||= {};
  for (const k of Object.keys(state.roof)) if (now - +k > KEEP + 3 * 3600e3) delete state.roof[k];
  const last = Math.max(0, ...Object.keys(state.roof).map(Number)), full = Object.keys(state.roof).length >= KEEP / half;
  if (full && now - last < 2 * half - 12 * 60e3) return; // nothing new to expect yet
  const stamp = (f) => startMs(f.match(/_(\d{12})\d*_\d+\.zip/)[1]) - 25 * 60e3;
  // The time in a file's name is when it was made: the half hour it holds ended up to half an hour earlier.
  const files = latest(await get(`${base}/ACTUAL/`, 'text'), 'ACTUAL_MEASUREMENT').filter((f) => now - stamp(f) < KEEP + 2 * half && !(state.roofFiles || []).includes(f)).slice(0, max);
  await Promise.all(files.map(async (f) => {
    try { Object.assign(state.roof, parseRoof(await unzipText(await get(`${base}/ACTUAL/${f}`, 'bytes')), 'INTERVAL_DATETIME', 'POWER')); (state.roofFiles ||= []).push(f); } catch { /* tried again next run */ }
  }));
  state.roofFiles = (state.roofFiles || []).sort().slice(-110);
  const [f] = latest(await get(`${base}/FORECAST/`, 'text'), 'FORECAST');
  if (f && f !== state.roofNextFile) {
    const all = parseRoof(await unzipText(await get(`${base}/FORECAST/${f}`, 'bytes')), 'INTERVAL_DATETIME', 'POWERMEAN');
    state.roofNext = { ...Object.fromEntries(Object.entries(state.roofNext || {}).filter(([k]) => now - +k < 4 * 3600e3)), ...Object.fromEntries(Object.entries(all).filter(([k]) => +k - now < 3 * 3600e3)) };
    state.roofNextFile = f;
  }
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
  await rooftop(state, get, now, max).catch((e) => console.error('rooftop', e.message));
  state.updated = new Date(now).toISOString();
  return { state, added: todo.length };
}

// Rows for one region in the shape sources.js builds from: [ms, fuel, MW] and [ms, MW].
export function regionRows(state, region, since) {
  const rows = [], lrows = [];
  for (const [k, o] of Object.entries(state?.iv || {})) {
    const ms = +k; if (ms < since) continue;
    const half = Math.floor(ms / (30 * 60e3)) * 30 * 60e3, roof = state.roof?.[half]?.[region] ?? state.roofNext?.[half]?.[region];
    if (roof === undefined) continue; // too low without it
    if (o.g?.[region]) { for (const [f, v] of Object.entries(o.g[region])) rows.push([ms, f, v]); rows.push([ms, 'solar', roof]); }
    if (o.d?.[region] !== undefined) lrows.push([ms, o.d[region] + roof]);
  }
  return { rows, lrows };
}
