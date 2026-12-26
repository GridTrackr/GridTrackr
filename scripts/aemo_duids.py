"""Rebuild src/aemo-duids.js: AEMO plant units (DUID) -> [region, fuel].

Source: AEMO's weekly CO2EII_AVAILABLE_GENERATORS list on NEMWEB (Reports/Current/CDEII).
Run: python scripts/aemo_duids.py
"""
import csv, io, json, os, re, urllib.request

BASE = 'https://nemweb.com.au/Reports/Current/CDEII/'
UA = {'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}
FUEL = {
    'Black coal': 'coal', 'Brown coal': 'lignite',
    'Natural Gas (Pipeline)': 'gas', 'Coal seam methane': 'gas', 'Coal Seam Methane': 'gas', 'Coal mine waste gas': 'gas', 'Ethane': 'gas',
    'Diesel oil': 'oil', 'Kerosene - non aviation': 'oil',
    'Hydro': 'hydro', 'Wind': 'wind', 'Solar': 'solar', 'Battery Storage': 'storage',
    'Landfill biogas methane': 'biomass', 'Biomass and industrial materials': 'biomass', 'Bagasse': 'biomass', 'Other Biofuels': 'biomass',
}
# Generating units that report output but are missing from the list. Loads (pumps, DG_/RT_ placeholders) stay out.
EXTRA = {
    'BRAEMAR3': ['QLD1', 'gas'], 'BRAEMAR6': ['QLD1', 'gas'], 'CG2': ['NSW1', 'gas'], 'CG4': ['NSW1', 'gas'],
    'JLA02': ['VIC1', 'gas'], 'JLA03': ['VIC1', 'gas'], 'JLA04': ['VIC1', 'gas'], 'JLB02': ['VIC1', 'gas'], 'JLB03': ['VIC1', 'gas'],
    'QPS2': ['SA1', 'gas'], 'QPS4': ['SA1', 'gas'], 'ERGT01': ['NSW1', 'oil'],
    'KAREEYA3': ['QLD1', 'hydro'], 'KAREEYA4': ['QLD1', 'hydro'], 'RUBICON': ['VIC1', 'hydro'], 'ROWALLAN': ['TAS1', 'hydro'],
    'TULLYSM1': ['QLD1', 'biomass'], 'WKIEWA2': ['VIC1', 'hydro'], 'KIDSPHL1': ['QLD1', 'pumped_storage'], 'KIDSPHL2': ['QLD1', 'pumped_storage'],
}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


listing = get(BASE).decode('utf-8', 'replace')
name = sorted(set(re.findall(r'CO2EII_AVAILABLE_GENERATORS_\d+_\d+_\d+\.CSV', listing)))[-1]
m, unknown = {}, set()
for r in csv.reader(io.StringIO(get(BASE + name).decode('utf-8', 'replace'))):
    if r and r[0] == 'D':
        f = FUEL.get(r[9])
        if not f:
            unknown.add(r[9]); f = 'other'
        m[r[5]] = [r[7], f]
for k, v in EXTRA.items():
    m.setdefault(k, v)
out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'aemo-duids.js')
with open(out, 'w', encoding='utf-8') as fh:
    fh.write(f"// AEMO NEM plant units (DUID) to [region, fuel], from {name} (NEMWEB, CDEII folder), plus a few units missing from it.\n"
             "// Units not listed (mostly loads such as pumps) are left out of generation. Rebuild with scripts/aemo_duids.py.\n"
             f"export const DUIDS = {json.dumps(m, separators=(',', ':'))};\n")
print(f'{len(m)} units written from {name}; unknown fuel names: {sorted(unknown) or "none"}')
