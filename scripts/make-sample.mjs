// Writes clearly-labelled SAMPLE data to public/data/storage.json so the site works
// before the AGSI API key is set up. The real file is produced by fetch-agsi.mjs.
import { writeFile } from 'node:fs/promises';
import { COUNTRIES } from './countries.mjs';

// Rough working gas volumes in TWh (illustrative only).
const WGV = { AT: 100, BE: 9, BG: 6, HR: 5, CZ: 36, DK: 10, FR: 132, DE: 250, HU: 69, IT: 197, LV: 24, NL: 143, PL: 36, PT: 4, RO: 33, SK: 39, ES: 35, SE: 0.1, GB: 15, UA: 300, RS: 5 };
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const today = new Date(); today.setUTCHours(0, 0, 0, 0);
const days = 400;
function curve(offset, amp) {
  const hist = [];
  for (let i = days; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 864e5);
    const doy = (d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / 864e5;
    // peaks around 1 Nov (doy ~305), trough around 1 Apr (doy ~90)
    const f = Math.max(3, Math.min(100, 58 + offset + amp * Math.sin(((doy - 197) / 365) * 2 * Math.PI) + (rnd() - 0.5)));
    hist.push([d.toISOString().slice(0, 10), Math.round(f * 100) / 100]);
  }
  return hist;
}
function summary(hist, wgv) {
  const [gasDay, full] = hist[hist.length - 1];
  const prev = hist[hist.length - 2][1];
  const yearAgo = hist[hist.length - 366][1];
  const net = Math.round(((prev - full) / 100) * wgv * 1000 * 10) / 10;
  return {
    gasDay, full, gasInStorage: Math.round((full / 100) * wgv * 100) / 100, workingGasVolume: wgv,
    injection: net < 0 ? -net : 0, withdrawal: net > 0 ? net : 0, netWithdrawal: net,
    trend: Math.round((full - prev) * 100) / 100, consumption: null, consumptionFull: null, status: 'E',
    fullYearAgo: yearAgo, history: hist,
  };
}
const countries = {};
for (const c of COUNTRIES.filter((c) => WGV[c.iso2])) {
  countries[c.iso2] = { name: c.name, ...summary(curve((rnd() - 0.5) * 30, 30 + rnd() * 10), WGV[c.iso2]) };
}
const eu = summary(curve(0, 35), 1130);
await writeFile(new URL('../public/data/storage.json', import.meta.url), JSON.stringify({
  source: 'SAMPLE DATA, not real. Replace by running the "Update gas data" workflow with an AGSI_API_KEY.',
  sample: true, generatedAt: new Date().toISOString(), eu, countries, failures: [],
}));
console.log('wrote sample data');
