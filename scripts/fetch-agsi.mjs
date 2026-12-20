// Fetches European gas storage data from GIE AGSI+ and writes public/data/storage.json.
// Needs a free API key from https://agsi.gie.eu/account in the AGSI_API_KEY env var.
// Runs daily in GitHub Actions (.github/workflows/update-data.yml). Node 20+, no dependencies.
import { writeFile, mkdir } from 'node:fs/promises';
import { COUNTRIES } from './countries.mjs';

const KEY = process.env.AGSI_API_KEY;
if (!KEY) {
  console.error('AGSI_API_KEY is not set. Register for a free key at https://agsi.gie.eu/account');
  process.exit(1);
}

const BASE = 'https://agsi.gie.eu/api';
const HISTORY_DAYS = 400; // a bit over a year, for the year-on-year comparison
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (v === null || v === undefined || v === '' || v === '-' ? null : Number(v));

// AGSI allows 60 calls/minute; stay well under it.
async function get(params) {
  const url = `${BASE}?${new URLSearchParams(params)}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(1500);
    const res = await fetch(url, { headers: { 'x-key': KEY, accept: 'application/json' } });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) { await sleep(65_000 * attempt); continue; }
    throw new Error(`${res.status} for ${url}`);
  }
  throw new Error(`gave up on ${url}`);
}

async function series(params) {
  const from = new Date(Date.now() - HISTORY_DAYS * 864e5).toISOString().slice(0, 10);
  const rows = [];
  for (let page = 1; ; page++) {
    const body = await get({ ...params, from, size: 300, page });
    rows.push(...(body.data || []));
    if (!body.last_page || page >= body.last_page) break;
  }
  // newest first -> oldest first
  return rows.filter((r) => r.gasDayStart).sort((a, b) => a.gasDayStart.localeCompare(b.gasDayStart));
}

function summarise(rows) {
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const yearAgoDate = new Date(new Date(last.gasDayStart).getTime() - 365 * 864e5).toISOString().slice(0, 10);
  const yearAgo = rows.find((r) => r.gasDayStart >= yearAgoDate);
  return {
    gasDay: last.gasDayStart,
    full: num(last.full), // % of working gas volume
    gasInStorage: num(last.gasInStorage), // TWh
    workingGasVolume: num(last.workingGasVolume), // TWh
    injection: num(last.injection), // GWh/d
    withdrawal: num(last.withdrawal), // GWh/d
    netWithdrawal: num(last.netWithdrawal), // GWh/d
    trend: num(last.trend), // percentage-point change vs previous day
    consumption: num(last.consumption), // TWh/yr (country level)
    consumptionFull: num(last.consumptionFull), // storage as % of annual consumption
    status: last.status || null, // C confirmed, E estimated, N no data
    fullYearAgo: yearAgo ? num(yearAgo.full) : null,
    history: rows.map((r) => [r.gasDayStart, num(r.full)]).filter(([, f]) => f !== null),
  };
}

const countries = {};
const failures = [];
for (const c of COUNTRIES.filter((c) => !c.context)) {
  try {
    const s = summarise(await series({ country: c.iso2.toLowerCase() }));
    if (s && s.workingGasVolume) countries[c.iso2] = { name: c.name, ...s };
    console.log(c.iso2, s ? `${s.full}% on ${s.gasDay}` : 'no data');
  } catch (e) {
    failures.push(c.iso2);
    console.warn(c.iso2, 'failed:', e.message);
  }
}

let eu = null;
try { eu = summarise(await series({ type: 'eu' })); } catch (e) { console.warn('EU aggregate failed:', e.message); }

if (Object.keys(countries).length < 5) {
  console.error('Too few countries fetched, keeping the previous file.');
  process.exit(1);
}

const out = {
  source: 'GIE AGSI+ (agsi.gie.eu)',
  sample: false,
  generatedAt: new Date().toISOString(),
  eu,
  countries,
  failures,
};
await mkdir(new URL('../public/data/', import.meta.url), { recursive: true });
await writeFile(new URL('../public/data/storage.json', import.meta.url), JSON.stringify(out));
console.log(`wrote ${Object.keys(countries).length} countries`);
