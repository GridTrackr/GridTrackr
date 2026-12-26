"""New Zealand, per island: public/data/nz/<month>.json (half-hourly, for the API) and public/data/history/NZ-N.json, NZ-S.json (per day).

    python scripts/nz.py                 bring the last two months up to date
    python scripts/nz.py --from 2021-01  build every month from then on

Source: the Electricity Authority's EMI datasets, CC BY 4.0.
  Generation_MD                    metered output of every plant, half-hourly, published once a month
  DispatchNodalPricesAndVolumes    the dispatch every five minutes, published daily: output per unit until the metered file is there, and load
"""
import collections
import concurrent.futures
import csv
import datetime as dt
import io
import json
import pathlib
import sys
import urllib.error
import urllib.request
import zoneinfo

import history as h

BASE = 'https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale'
OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/nz'
TZ, DAY = zoneinfo.ZoneInfo('Pacific/Auckland'), dt.timedelta(days=1)
FUELS = {'hydro': 'hydro', 'hyd': 'hydro', 'geo': 'geothermal', 'wind': 'wind', 'win': 'wind', 'solar': 'solar', 'sol': 'solar', 'gas': 'gas', 'coal': 'coal',
         'diesel': 'oil', 'wood': 'biomass', 'ele': 'storage'}
# Dispatch units at a connection point shared by plants of different fuels, and plants that are missing from the metered file
UNITS = {'HLY5': 'gas', 'HLY6': 'gas', 'HLY': 'coal', 'MOK': 'geothermal', 'WKM': 'hydro', 'NGA': 'geothermal', 'NAP': 'geothermal', 'HBK': 'hydro', 'GLB': 'storage', 'GLN': 'other', 'KMI': 'hydro',
         'KUM': 'hydro', 'EDS': 'solar', 'RGT': 'solar', 'PKN': 'solar', 'PUK': 'solar', 'LAU': 'solar'}
ISLAND = {'WHI': 'N', 'MKE': 'N', 'OHG': 'N', 'RPO': 'N', 'WPG': 'S', 'ARG': 'S'}  # connection points that are not in the dispatch file


def table(path):
    try:
        with urllib.request.urlopen(urllib.request.Request(f'{BASE}/{path}', headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}), timeout=120) as r:
            return list(csv.DictReader(io.StringIO(r.read().decode('utf-8-sig'))))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def start(day):  # midnight in New Zealand, as a UTC time
    return dt.datetime.combine(day, dt.time(), TZ).astimezone(dt.timezone.utc)


def metered(month):
    return table(f'Generation/Generation_MD/{month:%Y%m}_Generation_MD.csv')


def dispatch(day, fuel_at):
    """{ (island, fuel or 'load'): [MW per half hour] } of one day, and the island of each connection point."""
    rows = table(f'DispatchAndPricing/NodalPricesAndVolumes/{day:%Y}/{day:%Y%m%d}_DispatchNodalPricesAndVolumes.csv')
    if not rows:
        return None, {}, set()
    sums, runs, island, unknown = collections.defaultdict(float), collections.defaultdict(set), {}, set()
    for r in rows:
        z, p, poc, unit = r['Island'][:1], int(r['TradingPeriodNumber']), r['PointOfConnectionCode'], r['UnitCode']
        if not z:
            continue
        island[poc] = z
        runs[p].add(r['RunDateTime'])
        sums[z, 'load', p] += float(r['LoadMegawatts'] or 0)
        mw = float(r['GenerationMegawatts'] or 0)
        if unit != 'N/A' and mw:
            f = next((UNITS[k] for k in (unit, unit[:4], unit[:3]) if k in UNITS), None) or fuel_at.get(poc)
            if not f:
                unknown.add((poc, unit, r['PlantName']))
            sums[z, f or 'other', p] += mw
    n = round((start(day + DAY) - start(day)).total_seconds() / 1800)
    out = {k: [round(sums[(*k, p)] / len(runs[p]), 1) if runs.get(p) else None for p in range(1, n + 1)] for k in {k[:2] for k in sums}}
    return out, island, unknown


def main(args):
    today = dt.datetime.now(TZ).date()
    this = today.replace(day=1)
    first = dt.date.fromisoformat(args[args.index('--from') + 1] + '-01') if '--from' in args else (this - DAY).replace(day=1)
    months = []
    while first <= this:
        months.append(first)
        first = (first + 32 * DAY).replace(day=1)
    known = OUT / 'plants.json'  # connection point -> island and fuel, kept from earlier runs
    plants = json.loads(known.read_text()) if known.exists() else {'island': {}, 'fuel': {}}
    if not plants['island']:
        plants['island'] = next(i for i in (dispatch(today - k * DAY, {})[1] for k in range(3, 9)) if i)
    with concurrent.futures.ThreadPoolExecutor(6) as ex:
        md = dict(zip(months, ex.map(metered, months)))
    for rows in md.values():
        for r in rows or []:
            plants['fuel'][r['POC_Code']] = FUELS.get(r['Fuel_Code'].lower(), 'other')
    history = {z: h.load(f'NZ-{z}') for z in 'NS'}
    strange = set()
    for m in months:
        end = (m + 32 * DAY).replace(day=1)
        t0, steps = start(m), round((start(end) - start(m)).total_seconds() / 1800)
        file = OUT / f'{m:%Y-%m}.json'
        old = json.loads(file.read_text()) if file.exists() else {'zones': {}}
        data = {z: {k: v for k, v in old['zones'].get(z, {}).items()} for z in 'NS'}
        blank = lambda: [None] * steps
        days = [m + i * DAY for i in range((end - m).days) if m + i * DAY < today]
        at = lambda d: round((start(d) - t0).total_seconds() / 1800)
        # the dispatch, for days that are not in the file yet; only for the last two months, as these files are large
        if m >= (this - DAY).replace(day=1):
            todo = [d for d in days if (data['N'].get('load') or blank())[at(d)] is None]
            with concurrent.futures.ThreadPoolExecutor(4) as ex:
                for d, (got, isl, unknown) in zip(todo, ex.map(lambda d: dispatch(d, plants['fuel']), todo)):
                    strange |= unknown
                    plants['island'].update(isl)
                    for (z, k), v in (got or {}).items():
                        data[z].setdefault(k, blank())[at(d):at(d) + len(v)] = v
        if md[m]:  # metered output replaces the dispatched output
            sums, seen = collections.defaultdict(float), set()
            for r in md[m]:
                poc, d = r['POC_Code'], dt.date.fromisoformat(r['Trading_Date'])
                z = plants['island'].get(poc) or ISLAND.get(poc[:3]) or next((i for p, i in plants['island'].items() if p[:3] == poc[:3]), None)
                if not z:
                    strange.add((poc, r['Gen_Code'], 'no island'))
                    continue
                f = FUELS.get(r['Fuel_Code'].lower(), 'other')
                for p in range(1, 51):
                    if r[f'TP{p}']:
                        i = at(d) + p - 1
                        sums[z, f, i] += float(r[f'TP{p}']) / 500  # kWh per half hour -> MW
                        seen.add(i)
            for z in 'NS':
                data[z] = {k: v for k, v in data[z].items() if k == 'load'}
                for f in {k[1] for k in sums if k[0] == z}:
                    data[z][f] = [round(sums[z, f, i], 1) if i in seen and i < steps else None for i in range(steps)]
        for z in 'NS':
            for d in days:
                a, n = at(d), at(d + DAY) - at(d)
                v = {k: [x for x in s[a:a + n] if x is not None] for k, s in data[z].items()}
                v = {k: sum(s) / len(s) for k, s in v.items() if len(s) >= 0.9 * n}
                if any(k != 'load' for k in v):
                    history[z][d] = v
        OUT.mkdir(parents=True, exist_ok=True)
        file.write_text(json.dumps({'t0': t0.strftime('%Y-%m-%dT%H:%MZ'), 'zones': data}, separators=(',', ':')))
    known.write_text(json.dumps(plants, separators=(',', ':')))
    for z in 'NS':
        h.save(f'NZ-{z}', history[z])
    if strange:
        print('not placed:', sorted(strange))


if __name__ == '__main__':
    main(sys.argv[1:])
