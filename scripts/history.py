"""Daily averages per zone, for the month, year and all-years views: public/data/history/<zone>.json

    python scripts/history.py                 bring every zone up to date (re-reads the last 40 days)
    python scripts/history.py --full DE FR    build those countries from their first day

A day is the zone's own calendar day. Values are average MW over that day; today and half-published days are left out.
Format: { "first": "2018-01-01", "series": { fuel: [MW or null, ...] }, "load": [...] }, one value per day.
Standard library only. Fuel names and definitions match src/sources.js.
"""
import collections
import concurrent.futures
import csv
import datetime as dt
import html
import io
import json
import os
import pathlib
import re
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zoneinfo

OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/history'
DAY = dt.timedelta(days=1)
UTC = dt.timezone.utc
TODAY = dt.date.today()


def get(url, tries=6, **params):
    if params:
        url += ('&' if '?' in url else '?') + urllib.parse.urlencode(params)
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', 'Accept': 'application/json'})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or k == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError):
            if k == tries - 1:
                raise
        time.sleep(8 * (k + 1))


def hours(day, tz):
    """Length of a calendar day: 23, 24 or 25 hours."""
    a = dt.datetime.combine(day, dt.time(), zoneinfo.ZoneInfo(tz))
    b = dt.datetime.combine(day + DAY, dt.time(), zoneinfo.ZoneInfo(tz))
    return (b.astimezone(UTC) - a.astimezone(UTC)).total_seconds() / 3600


class Mean:
    """Averages readings into days. A day needs 90% of its readings."""
    def __init__(self):
        self.s = collections.defaultdict(lambda: [0.0, 0])

    def add(self, day, key, v):
        if v is not None:
            x = self.s[day, key]
            x[0] += v
            x[1] += 1

    def days(self, per_hour, tz):
        out = collections.defaultdict(dict)
        for (day, key), (total, n) in self.s.items():
            if n >= 0.9 * per_hour * hours(day, tz):
                out[day][key] = total / n
        return out


def months(a, b):
    while a <= b:
        nxt = (a.replace(day=1) + dt.timedelta(days=32)).replace(day=1)
        yield a, min(b, nxt - DAY)
        a = nxt


def pool(fn, jobs, n):
    with concurrent.futures.ThreadPoolExecutor(n) as ex:
        return list(ex.map(lambda j: fn(*j), jobs))


# Each reader returns { zone: { day: { fuel: MW, 'load': MW } } } from day a to day b.

def de(a, b, region='DE'):
    ids = {1223: 'lignite', 1224: 'nuclear', 1225: 'wind_offshore', 1226: 'hydro', 1227: 'other', 1228: 'other', 4066: 'biomass',
           4067: 'wind_onshore', 4068: 'solar', 4069: 'coal', 4070: 'pumped_storage', 4071: 'gas', 410: 'load'}
    base, tz = 'https://www.smard.de/app/chart_data', zoneinfo.ZoneInfo('Europe/Berlin')
    stamps = get(f'{base}/4071/{region}/index_day.json')['timestamps']
    date = lambda ms: dt.datetime.fromtimestamp(ms / 1000, tz).date()
    stamps = [s for s in stamps if a.year <= (date(s) + dt.timedelta(days=5)).year <= b.year]

    def one(i, s):
        try:
            return i, get(f'{base}/{i}/{region}/{i}_{region}_day_{s}.json')['series']
        except urllib.error.HTTPError as e:
            if e.code == 404:  # nuclear, after it ended, and fuels Luxembourg does not have
                return i, []
            raise
    out = collections.defaultdict(lambda: collections.defaultdict(float))
    for i, series in pool(one, [(i, s) for i in ids for s in stamps], 8):
        for ms, mwh in series:
            d = date(ms)
            if mwh is not None and a <= d <= b:
                out[d][ids[i]] += mwh / hours(d, 'Europe/Berlin')
    return {region: {d: v for d, v in out.items() if 'load' in v and 'solar' in v}}


def fr(a, b):
    base = 'https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets'
    cols = {'nucleaire': 'nuclear', 'gaz': 'gas', 'charbon': 'coal', 'fioul': 'oil', 'solaire': 'solar', 'bioenergies': 'biomass',
            'hydraulique': 'hydro', 'hydraulique_step_turbinage': 'pumped_storage', 'eolien': 'wind', 'consommation': 'load'}
    # Batteries, and wind split into on and offshore, exist only in the real-time dataset, so they are left out here.
    out = {}
    for ds in ('eco2mix-national-tr', 'eco2mix-national-cons-def'):  # the consolidated figures replace the real-time ones
        rows = get(f'{base}/{ds}/exports/json', timezone='Europe/Paris',
                   select=','.join(f'avg({c}) as {c}' for c in cols) + ',count(nucleaire) as n',
                   where=f"date_heure >= date'{a - DAY}' and date_heure <= date'{b + 2 * DAY}'", group_by="date_format(date_heure, 'yyyy-MM-dd') as d")
        for r in rows:
            d = dt.date.fromisoformat(r['d'])
            if not a <= d <= b or (r['n'] or 0) < 44:
                continue
            v = {f: r[c] for c, f in cols.items() if r[c] is not None}
            ps = v.get('pumped_storage') or 0
            if 'hydro' in v:
                v['hydro'] -= ps
            out[d] = v
    return {'FR': out}


def be(a, b):
    fuels = {'Nuclear': 'nuclear', 'Fossil Gas': 'gas', 'Fossil Hard coal': 'coal', 'Fossil Oil': 'oil', 'Wind Onshore': 'wind_onshore',
             'Wind Offshore': 'wind_offshore', 'Solar': 'solar', 'Biomass': 'biomass', 'Hydro Run-of-river and poundage': 'hydro',
             'Hydro Pumped Storage': 'pumped_storage', 'Energy Storage': 'storage'}
    base = 'https://opendata.elia.be/api/explore/v2.1/catalog/datasets'
    q = dict(timezone='Europe/Brussels', where=f"datetime >= date'{a - DAY}' and datetime <= date'{b + 2 * DAY}'")
    out = collections.defaultdict(lambda: collections.defaultdict(float))
    for r in get(f'{base}/ods201/exports/json', select='sum(generatedpower) as p,count(*) as n', group_by="date_format(datetime, 'yyyy-MM-dd') as d,fueltypeentsoe", **q):
        d = dt.date.fromisoformat(r['d'])
        if a <= d <= b and r['n'] >= 84:  # Elia leaves the value empty while a plant type is not producing: that counts as zero
            out[d][fuels.get(r['fueltypeentsoe'], 'other')] += (r['p'] or 0) / (hours(d, 'Europe/Brussels') * 4)
    for r in get(f'{base}/ods001/exports/json', select='avg(totalload) as p,count(totalload) as n', group_by="date_format(datetime, 'yyyy-MM-dd') as d", **q):
        d = dt.date.fromisoformat(r['d'])
        if d in out and r['p'] is not None and r['n'] >= 84:
            out[d]['load'] = r['p']
    return {'BE': out}


def gb_local(a, b):
    """Solar and small wind on Britain's local networks, NESO's estimates per half hour: { utc: (solar, wind) }.
    Also kept per month in public/data/gb for the API, with the forecast for the coming days in case NESO does not answer."""
    api, out, z = 'https://api.neso.energy/api/3/action', {}, zoneinfo.ZoneInfo('Europe/London')
    years = {r['name'][-4:]: r['id'] for r in get(f'{api}/package_show', id='historic-demand-data')['result']['resources'] if r['format'] == 'CSV'}
    for k, rid in enumerate([years[str(y)] for y in range(a.year, b.year + 1) if str(y) in years] + ['177f6fa4-ae49-4182-81ea-0c6b35f26ca6']):  # the last one is the newest two months
        if k:
            time.sleep(31)  # NESO allows two of these requests a minute
        q = f'SELECT "SETTLEMENT_DATE" AS d,"SETTLEMENT_PERIOD" AS p,"EMBEDDED_SOLAR_GENERATION" AS s,"EMBEDDED_WIND_GENERATION" AS w FROM "{rid}"'
        for r in get(f'{api}/datastore_search_sql', sql=q)['result']['records']:
            d = dt.date.fromisoformat(r['d'][:10]) if r['d'][:4].isdigit() else dt.datetime.strptime(r['d'], '%d-%b-%Y' if len(r['d']) == 11 else '%d-%b-%y').date()  # each year writes its dates in its own way
            if a - DAY <= d <= b + 4 * DAY and r['s'] is not None and r['w'] is not None:
                out[dt.datetime.combine(d, dt.time(), z).astimezone(UTC) + (int(r['p']) - 1) * dt.timedelta(minutes=30)] = (round(float(r['s'])), round(float(r['w'])))
    folder, by = OUT.parent / 'gb', collections.defaultdict(dict)
    folder.mkdir(exist_ok=True)
    for t, v in out.items():
        by[f'{t:%Y-%m}'][t] = v
    for m, new in by.items():
        t0, p = dt.datetime.fromisoformat(f'{m}-01T00:00+00:00'), folder / f'{m}.json'
        n = round(((t0 + 32 * DAY).replace(day=1) - t0) / dt.timedelta(minutes=30))
        old = json.loads(p.read_text()) if p.exists() else {'solar': [None] * n, 'wind': [None] * n}
        for t, v in new.items():
            i = round((t - t0) / dt.timedelta(minutes=30))
            old['solar'][i], old['wind'][i] = v
        p.write_text(json.dumps({'t0': f'{t0:%Y-%m-%dT%H:%MZ}', 'solar': old['solar'], 'wind': old['wind']}, separators=(',', ':')))
    return out


def gb_half(day, period):
    return dt.datetime.combine(dt.date.fromisoformat(day), dt.time(), zoneinfo.ZoneInfo('Europe/London')).astimezone(UTC) + (period - 1) * dt.timedelta(minutes=30)


def gb_load(a, b, local):
    m = Mean()
    for y in range(a.year, b.year + 1):
        for r in get('https://data.elexon.co.uk/bmrs/api/v1/demand/outturn/stream', settlementDateFrom=max(a, dt.date(y, 1, 1)), settlementDateTo=min(b, dt.date(y, 12, 31))):
            e = local.get(gb_half(r['settlementDate'], r['settlementPeriod']))
            if e and r['initialDemandOutturn'] is not None:
                m.add(dt.date.fromisoformat(r['settlementDate']), 'load', r['initialDemandOutturn'] + sum(e))
    return {d: v['load'] for d, v in m.days(2, 'Europe/London').items()}


def gb(a, b):
    fuels = {'CCGT': 'gas', 'OCGT': 'gas', 'COAL': 'coal', 'OIL': 'oil', 'NUCLEAR': 'nuclear', 'WIND': 'wind', 'NPSHYD': 'hydro',
             'PS': 'pumped_storage', 'BIOMASS': 'biomass', 'OTHER': 'other'}
    base = 'https://data.elexon.co.uk/bmrs/api/v1'

    def one(x, y):
        by = {}
        for r in get(f'{base}/datasets/FUELHH/stream', settlementDateFrom=x, settlementDateTo=y):
            if r['fuelType'] in fuels and r['generation'] is not None:
                by[r['settlementDate'], r['settlementPeriod'], r['fuelType']] = r['generation']
        return by
    m, local = Mean(), gb_local(a, b)
    half = collections.defaultdict(float)
    for by in pool(one, list(months(a, b)), 5):
        for (d, p, f), v in by.items():
            half[d, p, fuels[f]] += v
    for d, p in {k[:2] for k in half}:
        e = local.get(gb_half(d, p))
        if e:
            half[d, p, 'solar'] += e[0]
            half[d, p, 'wind'] += e[1]
        else:  # without the local part the total would be too low
            for f in set(fuels.values()):
                half.pop((d, p, f), None)
    for (d, p, f), v in half.items():
        m.add(dt.date.fromisoformat(d), f, v)
    out = m.days(2, 'Europe/London')
    for d, v in gb_load(a, b, local).items():
        if d in out:
            out[d]['load'] = v
    return {'GB-GBN': out}


def dk(a, b):
    ex = ['ExchangeGreatBelt', 'ExchangeGermany', 'ExchangeNetherlands', 'ExchangeGreatBritain', 'ExchangeNorway', 'ExchangeSweden', 'BornholmSE4']
    gen = ['ProductionGe100MW', 'ProductionLt100MW', 'OffshoreWindPower', 'OnshoreWindPower', 'SolarPower']
    ms = {'DK1': Mean(), 'DK2': Mean()}
    x = a
    while x <= b:  # one request at a time: Energinet limits how often it answers
        y = min(b, x + dt.timedelta(days=120))
        d = get('https://api.energidataservice.dk/dataset/ElectricityProdex5MinRealtime', tries=10, start=x, end=y + DAY, limit=0,
                columns='Minutes5DK,PriceArea,' + ','.join(gen + ex))
        for r in d['records']:
            m, day = ms.get(r['PriceArea']), dt.date.fromisoformat(r['Minutes5DK'][:10])
            if not m or any(r[k] is None for k in gen):
                continue
            m.add(day, 'thermal', r['ProductionGe100MW'] + r['ProductionLt100MW'])
            m.add(day, 'wind_offshore', r['OffshoreWindPower'])
            m.add(day, 'wind_onshore', r['OnshoreWindPower'])
            m.add(day, 'solar', r['SolarPower'])
            m.add(day, 'load', sum(r[k] or 0 for k in gen + ex))
        print('DK', x, y, len(d['records']), flush=True)
        x = y + DAY
        time.sleep(3)
    return {z: m.days(12, 'Europe/Copenhagen') for z, m in ms.items()}


def ie(a, b):
    """The dashboard is slow and drops measurements it cannot fetch in time, so each is asked for on its own, one request at a time."""
    f = lambda d: d.strftime('%d-%b-%Y')
    out = {}
    for zone, region in (('IE', 'ROI'), ('GB-NIR', 'NI')):
        m, y = Mean(), b
        while y >= a:  # every answer covers the 30 days up to dateTo
            by = collections.defaultdict(dict)
            for area in ('windactual', 'solaractual', 'generationactual', 'demandactual'):
                d = get('https://www.smartgriddashboard.com/api/chart/', tries=8, region=region, chartType='default', dateRange='month',
                        dateFrom=f(y - 29 * DAY), dateTo=f(y), areas=area)
                for r in d.get('Rows') or []:
                    if r['Value'] is not None:
                        by[r['EffectiveTime']][r['FieldName']] = r['Value']
            for t, o in by.items():
                day = dt.datetime.strptime(t[:11], '%d-%b-%Y').date()
                if not max(a, y - 29 * DAY) <= day <= y:
                    continue
                m.add(day, 'load', o.get('SYSTEM_DEMAND'))
                if 'GEN_EXP' in o and 'WIND_ACTUAL' in o:
                    solar = o.get('SOLAR_ACTUAL')  # not published for earlier years: then part of "all other sources"
                    m.add(day, 'wind', o['WIND_ACTUAL'])
                    m.add(day, 'solar', solar)
                    m.add(day, 'rest', max(0, o['GEN_EXP'] - o['WIND_ACTUAL'] - (solar or 0)))
            y -= 30 * DAY
        out[zone] = {d: v for d, v in m.days(4, 'Europe/Dublin').items() if 'rest' in v}
    return out


def own(query, zone, tz, per_hour, step, pause):
    """Finland and the US need a key, which only the live site has, so they are read through our own API, a few days at a time."""
    def read(a, b):
        m, z = Mean(), zoneinfo.ZoneInfo(tz)
        utc = lambda d: dt.datetime.combine(d, dt.time(), z).astimezone(UTC)
        t, end = utc(a), utc(b + DAY)
        while t < end:
            u = min(end, t + step * DAY)
            d = get(f'https://gridtrackr.com/api/power?{query}&measured=1', **{'from': f'{t:%Y-%m-%dT%H:00Z}', 'to': f'{u:%Y-%m-%dT%H:00Z}'})
            for ts, cols in ((d['t'], d['series']), ((d.get('load') or {}).get('t', []), {'load': (d.get('load') or {}).get('mw', [])})):
                day = [dt.datetime.fromisoformat(x).astimezone(z).date() for x in ts]
                for k, v in cols.items():
                    for i, x in zip(day, v):
                        m.add(i, k, x)
            t = u
            time.sleep(pause)
        return {zone: m.days(per_hour, tz)}
    return read



def br(a, b):
    """One file per year with every hour of the four subsystems and of the whole country (SIN), in Brasilia time."""
    names = {'SIN': 'BR', 'N': 'BR-N', 'NE': 'BR-NE', 'SE': 'BR-SE', 'S': 'BR-S'}
    cols = {3: 'hydro', 4: 'thermal', 5: 'wind', 6: 'solar', 7: 'load'}

    def one(y):
        req = urllib.request.Request(f'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/balanco_energia_subsistema_ho/BALANCO_ENERGIA_SUBSISTEMA_{y}.csv', headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'})
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.read().decode('utf-8-sig').splitlines()[1:]
    sums = collections.defaultdict(Mean)
    for lines in pool(one, [(y,) for y in range(a.year, b.year + 1)], 3):
        for line in lines:
            c = line.split(';')
            d = dt.date.fromisoformat(c[2][:10])
            if a <= d <= b:
                for i, k in cols.items():
                    sums[names[c[0].strip()]].add(d, k, float(c[i]) if c[i] else None)
    return {z: m.days(1, 'Etc/GMT+3') for z, m in sums.items()}



NEM = ('NSW1', 'QLD1', 'VIC1', 'SA1', 'TAS1')
NEMWEB = 'https://nemweb.com.au'
# Units that have closed or been renumbered since, so they are not in src/aemo-duids.js any more: Liddell, Torrens Island and others,
# and batteries that used to have one unit for discharging (G) and one for charging (L).
OLD = {**{f'LD0{i}': ('NSW1', 'coal', 1) for i in range(1, 5)}, **{u: ('SA1', 'gas', 1) for u in ('TORRA1', 'TORRA2', 'TORRA3', 'TORRA4', 'TORRB1', 'SATGS1', 'SATGN1')},
       'WKIEWA2': ('VIC1', 'hydro', 1), 'HVGTS': ('NSW1', 'oil', 1), 'MACKAYGT': ('QLD1', 'oil', 1), 'DALNTH01': ('SA1', 'storage', 1), 'BBATTERY': ('QLD1', 'storage', 1), 'BBATRYL1': ('QLD1', 'storage', -1),
       **{u: (r, 'storage', -1 if u.rstrip('12').endswith('L') else 1) for r, v in {
           'SA1': 'HPRG1 HPRL1 DALNTHL1 LBBG1 LBBL1 TIBG1 TIBL1 ADPBA1G ADPBA1L', 'VIC1': 'VBBG1 VBBL1 GANNBG1 GANNBL1 BALBG1 BALBL1 BULBESG1 BULBESL1 HBESSG1 HBESSL1 PIBESSG1 PIBESSL1',
           'QLD1': 'WDBESSG1 WDBESSL1 WANDBG1 WANDBL1 CHBESSG1 CHBESSL1', 'NSW1': 'WALGRVG1 WALGRVL1 QBYNBG1 QBYNBL1 RIVNBG2 RIVNBL2 RESS1G RESS1L DPNTBG1 DPNTBL1 BHBG1 BHBL1 CAPBES1G CAPBES1L'}.items() for u in v.split()}}
UNKNOWN = collections.Counter()  # plant units that are not in src/aemo-duids.js, with the sum of their readings


def au_file(url):
    """The lines of every CSV in a NEMWEB zip; the daily ones hold a zip per five minutes."""
    for k in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}), timeout=180) as r:
                raw = r.read()
            break
        except urllib.error.HTTPError as e:
            if e.code == 404 or k == 3:
                raise
            if e.code in (403, 429):
                time.sleep(60)
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if k == 3:
                raise
        time.sleep(5 * (k + 1))

    def lines(data):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for n in z.namelist():
                if n.lower().endswith('.zip'):
                    yield from lines(z.read(n))
                else:
                    with z.open(n) as f:
                        yield from io.TextIOWrapper(f, encoding='utf-8', errors='replace')
    return lines(raw)


def au_sums(scada, regions):
    """Sums and counts per (region, day, fuel), from one month or one day. Runs in a process of its own."""
    units = json.loads(re.search(r'DUIDS = (\{.*\})', (OUT.parents[2] / 'src/aemo-duids.js').read_text(encoding='utf-8'), re.S).group(1))
    s, times, unknown, dates = collections.defaultdict(float), collections.defaultdict(set), collections.Counter(), {}

    def day(t):  # market time (UTC+10); a reading is stamped with the end of its five minutes
        if t not in dates:
            dates[t] = (dt.datetime.strptime(t, '%Y/%m/%d %H:%M:%S') - dt.timedelta(minutes=5)).date()
        return dates[t]
    head = None
    for line in au_file(scada):
        c = line.rstrip().split(',')
        if c[0] == 'I':
            head = c.index('SETTLEMENTDATE'), c.index('DUID'), c.index('SCADAVALUE')
        elif c[0] == 'D' and c[2] == 'UNIT_SCADA' and c[head[2]]:
            d, mw = day(c[head[0]].strip('"')), float(c[head[2]])
            times[d, 'g'].add(c[head[0]])
            name = c[head[1]].strip('"')
            u = (*units[name], 1) if name in units else OLD.get(name)
            if u:
                s[u[0], d, u[1]] += mw * u[2]
            else:
                unknown[c[head[1]]] += mw
    head = None
    for line in au_file(regions):
        c = line.rstrip().split(',')
        if c[0] == 'I' and c[2] == 'REGIONSUM':
            head = [c.index(k) for k in ('SETTLEMENTDATE', 'REGIONID', 'INTERVENTION', 'TOTALDEMAND')]
        elif c[0] == 'D' and c[2] == 'REGIONSUM' and float(c[head[2]]) == 0:
            d = day(c[head[0]].strip('"'))
            times[d, 'l'].add(c[head[0]])
            s[c[head[1]].strip('"'), d, 'load'] += float(c[head[3]])
    return dict(s), {k: len(v) for k, v in times.items()}, unknown


def au_roof(days):
    """Rooftop solar per region and day: { (region, day): MW }. AEMO publishes it apart from the plants, and its demand leaves it out."""
    days, old, new, jobs = set(days), set(), set(), []
    for m in {d.replace(day=1) for d in days}:
        nxt = (m + 32 * DAY).replace(day=1)
        if (TODAY - nxt).days >= 20:
            name = f'PUBLIC_ARCHIVE%23ROOFTOP_PV_ACTUAL%23FILE01%23{m:%Y%m}010000.zip' if m >= dt.date(2024, 8, 1) else f'PUBLIC_DVD_ROOFTOP_PV_ACTUAL_{m:%Y%m}010000.zip'
            jobs.append(f'{NEMWEB}/Data_Archive/Wholesale_Electricity/MMSDM/{m:%Y}/MMSDM_{m:%Y_%m}/MMSDM_Historical_Data_SQLLoader/DATA/{name}')
        else:
            new |= {d for d in days if d.replace(day=1) == m}
    for where in ('Archive', 'Current'):  # one file per week, named after its first day, then one per half hour
        if new:
            page = text(f'{NEMWEB}/Reports/{where}/ROOFTOP_PV/ACTUAL/').decode('utf-8', 'replace')
            for n, t in sorted(set(re.findall(r'(PUBLIC_ROOFTOP_PV_ACTUAL_MEASUREMENT_(\d{8})\w*\.zip)', page))):
                f = dt.datetime.strptime(t, '%Y%m%d').date()
                held = {f + i * DAY for i in range(7)} if where == 'Archive' else {f, f - DAY}
                if held & new:
                    jobs.append(f'{NEMWEB}/Reports/{where}/ROOFTOP_PV/ACTUAL/{n}')
                    old |= held if where == 'Archive' else set()
            new -= old
    best = {}

    def one(url):
        head, out = None, []
        time.sleep(0.5)  # NEMWEB refuses whoever asks for too much at once
        for line in au_file(url):
            c = line.rstrip().split(',')
            if c[0] == 'I':
                head = [c.index(k) for k in ('INTERVAL_DATETIME', 'REGIONID', 'POWER', 'QI', 'TYPE')]
            elif c[0] == 'D' and c[head[2]]:
                t, r, mw, qi, kind = (c[i].strip('"') for i in head)
                out.append((t, r, float(qi or 0), kind == 'MEASUREMENT', float(mw)))
        return out
    for rows in pool(one, [(j,) for j in jobs], 2):
        for t, r, *v in rows:
            if r in NEM and v > best.get((t, r), []):
                best[t, r] = v
    s = collections.defaultdict(list)
    for (t, r), v in best.items():
        s[r, (dt.datetime.strptime(t, '%Y/%m/%d %H:%M:%S') - dt.timedelta(minutes=30)).date()].append(v[2])
    return {k: sum(v) / len(v) for k, v in s.items() if k[1] in days and len(v) >= 44}


def au(a, b):
    """AEMO's monthly archive, and its daily one for the months that are not in there yet. Days are in market time (UTC+10)."""
    have = set(load('AU-NSW1')) if (b - a).days < 60 else set()  # the daily run reads only what is new
    jobs, m = [], a.replace(day=1)
    while m <= b:
        nxt = (m + 32 * DAY).replace(day=1)
        days = [d for d in (m + i * DAY for i in range((nxt - m).days)) if a <= d <= b and d not in have]
        if days and (TODAY - nxt).days >= 20:  # published around the middle of the next month
            base = f'{NEMWEB}/Data_Archive/Wholesale_Electricity/MMSDM/{m:%Y}/MMSDM_{m:%Y_%m}/MMSDM_Historical_Data_SQLLoader/DATA/'
            name = (lambda t: f'PUBLIC_ARCHIVE%23{t}%23FILE01%23{m:%Y%m}010000.zip') if m >= dt.date(2024, 8, 1) else (lambda t: f'PUBLIC_DVD_{t}_{m:%Y%m}010000.zip')
            jobs.append((base + name('DISPATCH_UNIT_SCADA'), base + name('DISPATCHREGIONSUM')))
        else:
            jobs += [(f'{NEMWEB}/Reports/Archive/Dispatch_SCADA/PUBLIC_DISPATCHSCADA_{d:%Y%m%d}.zip', f'{NEMWEB}/Reports/Archive/DispatchIS_Reports/PUBLIC_DISPATCHIS_{d:%Y%m%d}.zip') for d in days]
        m = nxt
    total, count = collections.defaultdict(float), collections.Counter()
    with concurrent.futures.ProcessPoolExecutor(min(6, os.cpu_count() or 2)) as ex:
        runs = [(j, ex.submit(au_sums, *j)) for j in jobs]
        for (url, _), r in runs:
            try:
                s, n, unknown = r.result()
            except urllib.error.HTTPError as e:
                if e.code != 404:
                    raise
                print('not published yet:', url.rsplit('/', 1)[1])
                continue
            for k, v in s.items():
                total[k] += v
            count.update(n)
            UNKNOWN.update(unknown)
    out = {f'AU-{r}': collections.defaultdict(dict) for r in NEM}
    for (r, d, f), v in total.items():
        n = count[d, 'l' if f == 'load' else 'g']
        if a <= d <= b and n >= 260 and f'AU-{r}' in out:  # of 288
            out[f'AU-{r}'][d][f] = v / n
    roof = au_roof({d for v in out.values() for d in v})
    for zone, v in out.items():
        for d in list(v):
            if (zone[3:], d) not in roof:
                del v[d]  # too low without it; tried again the next day
                continue
            v[d]['solar'] = v[d].get('solar', 0) + roof[zone[3:], d]
            if 'load' in v[d]:
                v[d]['load'] += roof[zone[3:], d]
    return out


US = {'CAL': 'America/Los_Angeles', 'CAR': 'America/New_York', 'CENT': 'America/Chicago', 'FLA': 'America/New_York', 'MIDA': 'America/New_York', 'MIDW': 'America/Chicago', 'NE': 'America/New_York', 'NY': 'America/New_York', 'NW': 'America/Los_Angeles', 'SE': 'America/Chicago', 'SW': 'America/Phoenix', 'TEN': 'America/Chicago', 'TEX': 'America/Chicago'}


def us_regions(a, b):
    """EIA's 13 regions, through our own API. Its daily totals are quick to read but have gaps (November and December 2025, Tennessee in
    May and June 2026), so up to 75 days are worked out from the hourly figures, which are complete."""
    if (b - a).days <= 75:
        parts = pool(lambda r: own(f'zone=US-{r}', f'US-{r}', US[r], 1, 8, 0)(a, b), [(r,) for r in US], 3)
        return {zone: days for p in parts for zone, days in p.items()}
    b = min(b, TODAY - 3 * DAY)  # the newest days are often still incomplete

    def one(r, u, v):
        d = get(f'https://gridtrackr.com/api/power?zone=US-{r}&daily=eia', **{'from': f'{u}T00:00Z', 'to': f'{v + DAY}T00:00Z'})
        days = collections.defaultdict(dict)
        for t, cols in ((d['t'], d['series']), (d['load']['t'], {'load': d['load']['mwh']})):
            for k, vals in cols.items():
                for x, mwh in zip(t, vals):
                    if mwh is not None:
                        x_ = dt.date.fromisoformat(x)
                        days[x_][k] = mwh / hours(x_, US[r])
        return f'US-{r}', days
    jobs = [(r, u, min(b, u + 389 * DAY)) for r in US for u in (a + i * 390 * DAY for i in range((b - a).days // 390 + 1))]
    out = collections.defaultdict(dict)
    for zone, days in pool(one, jobs, 3):
        out[zone].update(days)
    return out


def text(url, data=None, headers=None, tries=5):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', **(headers or {})})
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if k == tries - 1 or (isinstance(e, urllib.error.HTTPError) and e.code not in (429, 500, 502, 503, 504)):
                raise
        time.sleep(5 * (k + 1))


def each_day(a, b):
    return [(a + i * DAY,) for i in range((b - a).days + 1)]


def esett(zones):
    """Totals per day (Danish time, as all of eSett) in MWh."""
    fuels = {'hydro': 'hydro', 'nuclear': 'nuclear', 'solar': 'solar', 'thermal': 'thermal', 'wind': 'wind_onshore', 'windOffshore': 'wind_offshore', 'energyStorage': 'storage', 'other': 'other'}

    def read(a, b):
        def one(zone, x, y):
            mid = lambda d: dt.datetime.combine(d, dt.time(), zoneinfo.ZoneInfo('Europe/Copenhagen')).astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%S.000Z')
            ask = lambda path: get(f'https://api.opendata.esett.com/{path}/Aggregate', start=mid(x), end=mid(y + DAY), mba=zones[zone], resolution='day') or []
            out, n = {}, lambda d: hours(d, 'Europe/Copenhagen')
            for r in ask('EXP16'):
                d = dt.date.fromisoformat(r['timestamp'][:10])
                if x <= d <= y:
                    out[d] = {f: r[k] / n(d) for k, f in fuels.items() if r[k] is not None}
            for r in ask('EXP15'):
                d = dt.date.fromisoformat(r['timestamp'][:10])
                if d in out and r['total'] is not None:
                    out[d]['load'] = -r['total'] / n(d)
            return zone, out
        res = collections.defaultdict(dict)
        for zone, days in pool(one, [(z, max(a, dt.date(y, 1, 1)), min(b, dt.date(y, 12, 31))) for z in zones for y in range(a.year, b.year + 1)], 2):
            res[zone].update(days)
        for days in res.values():  # a source that never had anything there says nothing; the newest day can still be half empty
            for f in {f for v in days.values() for f in v} - {'load'}:
                if not any(abs(v.get(f, 0)) >= 1 for v in days.values()):
                    for v in days.values():
                        v.pop(f, None)
        return res
    return read


def no(a, b):
    """eSett, and Elhub for the days eSett has not settled yet."""
    res = esett({'NO1': '10YNO_1________2', 'NO2': '10YNO_2________T', 'NO3': '10YNO_3________J', 'NO4': '10YNO_4________9', 'NO5': '10Y1001A1001A48H'})(a, b)
    fuels, x = {'hydro': 'hydro', 'thermal': 'thermal', 'wind': 'wind_onshore', 'solar': 'solar'}, max(a, b - 24 * DAY)
    z = zoneinfo.ZoneInfo('Europe/Oslo')
    mid = lambda d: dt.datetime.combine(d, dt.time(), z).isoformat()
    new = collections.defaultdict(lambda: collections.defaultdict(float))
    for ds, group in (('PRODUCTION_PER_GROUP_MBA_HOUR', 'productionGroup'), ('CONSUMPTION_PER_GROUP_MBA_HOUR', 'consumptionGroup')):
        for area in get('https://api.elhub.no/energy-data/v0/price-areas', dataset=ds, startDate=mid(x), endDate=mid(b + DAY))['data']:
            for r in next(v for v in area['attributes'].values() if isinstance(v, list)):
                d = dt.date.fromisoformat(r['startTime'][:10])
                new[area['id'], d]['load' if group == 'consumptionGroup' else fuels.get(r[group], 'other')] += r['quantityKwh'] / 1000 / hours(d, 'Europe/Oslo')
    for (zone, d), v in new.items():
        if d not in res[zone] and 'hydro' in v and 'load' in v:
            res[zone][d] = dict(v)
    return res


def ee(a, b):
    m, z = Mean(), zoneinfo.ZoneInfo('Europe/Tallinn')

    def one(x):
        y = min(b, x + 59 * DAY)
        f = lambda d: dt.datetime.combine(d, dt.time(), z).astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%S.000Z')
        by = collections.defaultdict(list)  # hourly at first, every 15 minutes later: made hourly here
        for r in get('https://dashboard.elering.ee/api/system/with-plan', start=f(x), end=f(y + DAY))['data']['real']:
            all_, wind, solar = r['production'], r['production_renewable'], r.get('solar_energy_production')  # what Elering calls renewable is wind alone
            if None not in (all_, wind, r['consumption']) and (solar is not None or x < dt.date(2020, 1, 1)):  # solar since 2020; it comes a day late
                by[r['timestamp'] // 3600].append((wind, solar, max(0, all_ - wind - (solar or 0)), r['consumption']))
        return x, y, by
    for x, y, by in pool(one, [(a + i * DAY,) for i in range(0, (b - a).days + 1, 60)], 3):
        for h, v in by.items():
            d = dt.datetime.fromtimestamp(h * 3600, z).date()
            if x <= d <= y:
                for k, vals in zip(('wind', 'solar', 'rest', 'load'), zip(*v)):
                    if None not in vals:
                        m.add(d, k, sum(vals) / len(vals))
    return {'EE': {d: v for d, v in m.days(1, 'Europe/Tallinn').items() if 'rest' in v}}


PSE = {'B01': 'biomass', 'B02': 'lignite', 'B03': 'gas', 'B04': 'gas', 'B05': 'coal', 'B06': 'oil', 'B10': 'pumped_storage', 'B11': 'hydro', 'B12': 'hydro', 'B14': 'nuclear', 'B15': 'other', 'B16': 'solar', 'B17': 'waste', 'B18': 'wind_offshore', 'B19': 'wind_onshore', 'B20': 'other', 'B25': 'storage'}


def pl(a, b):
    def one(report, fields, x, y):
        q = urllib.parse.quote(f"$select=business_date,dtime_utc,{fields}&$filter=business_date ge '{x}' and business_date le '{y}'&$first=60000", safe='$=&,')
        return get(f'https://api.raporty.pse.pl/api/{report}?{q}')['value']
    m = Mean()
    wind = {}  # all of it; the list by fuel has the wind onshore only, so the rest is at sea: nothing before July 2026
    for rows in pool(lambda x, y: one('his-wlk-cal', 'demand,wi', x, y), list(months(a, b)), 3):
        for r in rows:
            m.add(dt.date.fromisoformat(r['business_date']), 'load', r['demand'])
            if r['wi'] is not None and r['business_date'] >= '2026-07-01':
                wind[r['business_date'], r['dtime_utc']] = r['wi']
    for rows in pool(lambda x, y: one('his-gen-pal', 'alias_entsoe,value', x, y), list(months(a, b)), 3):
        at = collections.defaultdict(collections.Counter)
        for r in rows:
            if r['value'] is not None:
                at[r['business_date'], r['dtime_utc']][PSE.get(r['alias_entsoe'], 'other')] += float(str(r['value']).replace(',', '.'))
        for (d, t), v in at.items():
            if (d, t) in wind and 'wind_onshore' in v and 'wind_offshore' not in v:
                v['wind_offshore'] = max(0, wind[d, t] - v['wind_onshore'])
            for k, x in v.items():
                m.add(dt.date.fromisoformat(d), k, x)
    return {'PL': m.days(4, 'Europe/Warsaw')}


def cz(a, b):
    fuels = {'TPP': 'thermal', 'CCGT': 'gas', 'NPP': 'nuclear', 'HPP': 'hydro', 'PsPP': 'pumped_storage', 'AltPP': 'other', 'ApPP': 'other', 'WPP': 'wind', 'PVPP': 'solar'}

    def one(method, x, y):
        extra = '<para1>all</para1>' if method == 'Generation' else ''
        body = (f'<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><{method} xmlns="https://www.ceps.cz/CepsData/">'
                f'<dateFrom>{x}T00:00:00</dateFrom><dateTo>{y}T23:59:00</dateTo><agregation>HR</agregation><function>AVG</function><version>RT</version>{extra}</{method}></soap:Body></soap:Envelope>')
        s = text('https://www.ceps.cz/_layouts/CepsData.asmx', body.encode(), {'Content-Type': 'text/xml; charset=utf-8', 'SOAPAction': f'"https://www.ceps.cz/CepsData/{method}"'}).decode()
        names = dict(re.findall(r'<serie id="(\w+)" name="([^"\[]+?) *\[', s))
        return [(dt.date.fromisoformat(d[:10]), {names[k]: float(v) for k, v in re.findall(r'(value\d+)="([^"]+)"', rest)}) for d, rest in re.findall(r'<item date="([^"]+)"([^>]*)>', s)]
    m = Mean()
    for rows in pool(one, [(k, x, y) for k in ('Generation', 'Load') for x, y in months(a, b)], 3):
        for d, o in rows:
            if 'Load' in o:
                m.add(d, 'load', o['Load'])
                continue
            by = collections.defaultdict(float)
            for k, v in o.items():
                by[fuels.get(k, 'other')] += v
            for k, v in by.items():
                m.add(d, k, v)
    return {'CZ': {d: v for d, v in m.days(1, 'Europe/Prague').items() if 'thermal' in v}}


def xlsx(data):
    """The cells of the first sheet of an Excel file, as text."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        s = z.read('xl/worksheets/sheet1.xml').decode()
        shared = [re.sub(r'<[^>]+>', '', t) for t in re.findall(r'<si>(.*?)</si>', z.read('xl/sharedStrings.xml').decode(), re.S)] if 'xl/sharedStrings.xml' in z.namelist() else []
    for row in re.findall(r'<row[^>]*>(.*?)</row>', s, re.S):
        out = {}
        for attr, cell in re.findall(r'<c ([^>]*?)(?:/>|>(.*?)</c>)', row, re.S):
            v = re.sub(r'<[^>]+>', '', cell)
            out[re.search(r'r="([A-Z]+)', attr).group(1)] = shared[int(v)] if 't="s"' in attr else v
        yield out


def ro(a, b):
    """Transelectrica's chart as an Excel file: a reading about every ten minutes, on Romania's clock, half a year at a time."""
    P = '_SENGrafic_WAR_SENGraficportlet_'
    fuels = {'Consum': 'load', 'Carbune': 'coal', 'Hidrocarburi': 'gas', 'Ape': 'hydro', 'Nuclear': 'nuclear', 'Eolian': 'wind', 'Foto': 'solar', 'Biomasa': 'biomass'}
    m, x = Mean(), a
    while x <= b:
        y = min(b + DAY, x + 180 * DAY)
        q = {'p_p_id': 'SENGrafic_WAR_SENGraficportlet', 'p_p_lifecycle': 2, 'p_p_state': 'maximized', 'p_p_mode': 'view', 'p_p_cacheability': 'cacheLevelPage', f'{P}random': 'random', f'{P}excel': 'true'}
        for side, d in (('start', x), ('end', y)):
            q.update({f'{P}{side}_day': d.day, f'{P}{side}_month': d.month, f'{P}{side}_year': d.year, f'{P}{side}_Hour': 0, f'{P}{side}_Minute': 0})
        rows = list(xlsx(text('https://www.transelectrica.ro/widget/web/tel/sen-grafic?' + urllib.parse.urlencode(q))))
        col = {c: fuels.get(h.split('[')[0]) for c, h in rows[0].items()}
        for r in rows[1:]:
            t = re.match(r'(\d+)-(\d+)-(\d+) ', r.get('A', ''))
            if not t:
                continue
            d = dt.date(int(t[3]), int(t[2]), int(t[1]))
            if x <= d < y:
                for c, f in col.items():
                    if f and r.get(c):
                        m.add(d, f, max(0, float(r[c].rstrip('*'))))  # a star marks Transelectrica's own estimates
        x = y
        time.sleep(1)
    return {'RO': {d: v for d, v in m.days(6, 'Europe/Bucharest').items() if 'hydro' in v}}


def ba(a, b):
    """NOSBiH answers one day at a time and leaves the connection open afterwards, so reading stops where the answer ends."""
    m = Mean()
    def day(d):
        q = urllib.parse.urlencode({'action': 'production', 'production': f'date={d:%d.%m.%Y}.'}).encode()
        for k in range(4):
            try:
                req = urllib.request.Request('https://www.nosbih.ba/en/wp-admin/admin-ajax.php', data=q, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'})
                buf = b''
                with urllib.request.urlopen(req, timeout=20) as r:
                    while not buf.rstrip().endswith(b'}') and (part := r.read1(65536)):
                        buf += part
                return d, re.findall(r'production-actual">([\d.]*)<.*?consumption-actual">([\d.]*)<', json.loads(buf)['data'], re.S)
            except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError):
                if k == 3:
                    raise
                time.sleep(5 * (k + 1))
    for d, rows in pool(day, each_day(a, b), 2):
        for made, used in rows:
            if made and float(made):
                m.add(d, 'total', float(made))
                m.add(d, 'load', float(used) if used and float(used) else None)
    return {'BA': m.days(1, 'Europe/Sarajevo')}


def hu(a, b):
    """MAVIR allows 60 files an hour, so half a year of hours at a time."""
    fuels = {'Nukleáris': 'nuclear', 'Barnakőszén': 'lignite', 'Feketekőszén': 'coal', 'Gáz': 'gas', 'Olaj': 'oil', 'Szárazföldi szél': 'wind', 'Biomassza': 'biomass', 'Szemétégető': 'other',
             'Folyóvizes': 'hydro', 'Víztározós': 'hydro', 'Egyéb': 'other', 'Ipari PV': 'solar', 'SCTE PV': 'solar', 'HMKE PV': 'solar', 'Teljes terhelés': 'load'}
    m, z, x = Mean(), zoneinfo.ZoneInfo('Europe/Budapest'), a
    ms = lambda d: int(dt.datetime.combine(d, dt.time(), z).timestamp() * 1000)
    while x <= b:
        y = min(b, x + 179 * DAY)
        rows = list(xlsx(text(f'https://rtdwweb.mavir.hu/rtdwweb/webuser/chart/20002/export?exportType=xlsx&fromTime={ms(x)}&toTime={ms(y + DAY)}&periodType=min&period=60')))
        col = {c: next((f for k, f in fuels.items() if h.startswith(k)), None) for c, h in rows[0].items()}
        net = next(c for c, h in rows[0].items() if h.startswith('Nettó rendszerterhelés tény'))  # before 2025 MAVIR gives the load, like the production, without rooftop solar only
        for r in rows[1:]:
            t = re.match(r'(\d+)\.(\d+)\.(\d+) (\d+):(\d+)', r.get('A', ''))
            if not t:
                continue
            d = (dt.datetime(*map(int, t.groups())) - dt.timedelta(minutes=60)).date()  # stamped with the end of the hour
            by = collections.defaultdict(float)
            for c, f in col.items():
                if f and r.get(c):
                    by[f] += float(r[c])
            if 'load' not in by and r.get(net):
                by['load'] = float(r[net])
            if x <= d <= y:
                for k, v in by.items():
                    m.add(d, k, v)
        x = y + DAY
        time.sleep(5)
    return {'HU': {d: v for d, v in m.days(1, 'Europe/Budapest').items() if 'nuclear' in v}}


def si(a, b):
    """The page shows one day at a time."""
    url, f = 'https://www.eles.si/en/load-and-generation', 'dnn$ctr1613$View$ctl00$'
    first = text(url).decode('utf-8', 'replace')
    form = {k: html.unescape(v) for k, v in re.findall(r'<input type="hidden" name="([^"]+)"[^>]*?value="([^"]*)"', first)}

    def one(d):
        body = urllib.parse.urlencode({**form, '__EVENTTARGET': f + 'btn_ShowTimedData', f + 'pckDate': f'{d:%m.%d.%Y}'}).encode()
        s, out = text(url, body, {'Content-Type': 'application/x-www-form-urlencoded'}).decode('utf-8', 'replace'), {}
        for name, vals in re.findall(r'name: *"([^"]+)",\s*data: *\[([^\]]*)\]', s):
            k = {'HYDRO': 'hydro', 'THERMO': 'thermal', 'NPP': 'nuclear', 'ACTUAL LOAD': 'load'}.get(name.strip())
            v = [float(x) for x in vals.split(',') if x and x != 'NaN']
            if k and len(v) >= 22:
                out[k] = sum(v) / len(v)
        return d, out
    return {'SI': {d: v for d, v in pool(one, each_day(a, b), 3) if len(v) == 4}}


def bg(a, b):
    """The page shows one day at a time. Load comes from another one, which holds only the last ten days, so older days have none."""
    fuels = {'АЕЦ': 'nuclear', 'Кондензационни ТЕЦ': 'thermal', 'Топлофикационни ТЕЦ': 'thermal', 'Заводски ТЕЦ': 'thermal', 'ВЕЦ': 'hydro', 'Малки ВЕЦ': 'hydro',
             'ВяЕЦ': 'wind', 'ФЕЦ': 'solar', 'Био ЕЦ': 'biomass', 'ССЕБ - разреждане': 'storage'}

    def one(d):
        s, by = text(f'https://www.eso.bg/doc/?generation_per_day&date={d:%d.%m.%Y}').decode('utf-8', 'replace'), collections.defaultdict(float)
        n = len((re.search(r'xValues = \[([\d,]*)\]', s) or [0, ''])[1].split(','))
        for name, vals in re.findall(r"name: '([^']+)', y: \[([^\]]*)\]", s):
            v = [float(x) for x in vals.split(',') if x and x not in ('null', 'NaN')]
            if v and len(v) < n - 2:
                return d, {}  # too many hours without a figure
            if v:
                by[fuels.get(name, 'other')] += sum(v) / len(v)
        return d, dict(by) if n >= 22 else {}
    out = {d: v for d, v in pool(one, each_day(a, b), 3) if v.get('nuclear') is not None and sum(v.values())}
    for r in json.loads(text('https://www.eso.bg/api/load_plus_forecast.json.php').decode('utf-8-sig')):
        d = dt.datetime.strptime(r['name'], '%d.%m.%Y').date()
        if d in out and d < TODAY and len(r['data']) == 24 and all(r['data']):  # from today on it is a forecast
            out[d]['load'] = sum(map(float, r['data'])) / 24
    for d, v in load('BG').items():  # keep the load of days that are no longer on the page
        if d in out and 'load' in v:
            out[d].setdefault('load', v['load'])
    return {'BG': out}


def wa_fuel(code):
    """The fuel of a Western Australian plant; the same rules as waFuel in src/wa.js."""
    for pattern, fuel in ((r'_WF\d*$|_WWF$', 'wind'), (r'_PV\d*$', 'solar'), (r'_ESR\d*$|_BESS\d*$', 'storage'), (r'^(BW\d|COLLIE_G|MUJA_G)', 'coal'),
                          (r'^(ATLAS|BIOGAS|GOSNELLS|HENDERSON|RED_HILL|ROCKINGHAM|SOUTH_CARDUP|TAMALA_PARK|CANNING_MELVILLE|KALAMUNDA_LFG)', 'biomass'),
                          (r'^(TESLA|NAMKKN|WEST_KALGOORLIE|KALAMUNDA)', 'oil'), (r'WALPOLE', 'pumped_storage'), (r'_WTE_', 'other'),
                          (r'^(ALCOA_WGP|ALINTA_(PNJ|WGP)|ARROWSMITH|COCKBURN|KEMERTON|KWINANA_G|MUNGARRA|NEWGEN|PERTHENERGY|PINJAR|PPP_KCP|PRK_AG|STHRNCRS_EG|SWCJV|TIWEST)', 'gas')):
        if re.search(pattern, code):
            return fuel
    if re.search(r'_IL\d*$|_DSP_|_LD_|_IPT_|_INML', code):
        return None
    UNKNOWN[code] += 1
    return 'other'


def wa(a, b):
    """Western Australia: AEMO's metered output of every plant, half-hourly up to September 2023 and every 5 minutes since, plus its estimate
    of rooftop solar, which starts in November 2020 and comes about four days late. Days are in Perth time, the market's days run from 08:00."""
    base = 'https://data.wa.aemo.com.au/public'
    have = set(load('AU-WA')) if (b - a).days < 60 else set()
    want = {a + i * DAY for i in range((b - a).days + 1)} - have
    new, energy, steps, roof = dt.date(2023, 10, 1), collections.defaultdict(float), collections.defaultdict(set), Mean()
    if not want:
        return {'AU-WA': {}}

    def rooftop(y):
        out = []
        for name in (['distributed-pv/distributed-pv'] if y < 2024 else []) + (['estimated-dpv-csv/distributed-pv-new'] if y > 2022 else []):
            for r in csv.reader(io.StringIO(text(f'{base}/public-data/datafiles/{name}-{y}.csv').decode('utf-8-sig'))):
                if not r or not r[0][:1].isdigit():
                    continue
                if 'new' in name:
                    t, mw, weight = dt.datetime.strptime(r[0], '%d/%m/%Y %H:%M:%S'), r[1], 1
                else:
                    t, mw, weight = dt.datetime.fromisoformat(r[2]), r[3], 6
                if mw and (t.date() >= new) == ('new' in name) and t.date() in want:
                    out.append((t.date(), float(mw), weight))
        return out
    for rows in pool(rooftop, [(y,) for y in range(max(2020, min(want).year - 1), b.year + 1)], 3):
        for d, mw, weight in rows:
            for _ in range(weight):
                roof.add(d, 'solar', mw)
    roof = {d: v['solar'] for d, v in roof.days(12, 'Australia/Perth').items()}
    want &= set(roof)  # too low without it; tried again the next day

    def month(m):
        out = collections.Counter()
        for r in csv.reader(io.StringIO(text(f'{base}/public-data/datafiles/facility-scada/facility-scada-{m:%Y-%m}.csv').decode('utf-8-sig'))):
            if r and r[0][:2] == '20' and r[5]:
                t = dt.datetime.fromisoformat(r[2])
                out[t, r[4]] += float(r[5])
        return out

    def day(name):
        z = zipfile.ZipFile(io.BytesIO(text(f'{base}/market-data/wemde/facilityScada/previous/{name}')))
        out = collections.Counter()
        for r in json.loads(z.read(z.namelist()[0]).decode('utf-8-sig'))['data']['facilityScadaDispatchIntervals']:
            out[dt.datetime.fromisoformat(r['dispatchInterval']).replace(tzinfo=None), r['code']] += r['quantity'] or 0
        return out
    jobs = [(month, (m,)) for m, _ in months((min(want) - DAY).replace(day=1), new - DAY)] if want and min(want) < new else []
    if want and max(want) >= new:
        page = text(f'{base}/market-data/wemde/facilityScada/previous/').decode('utf-8', 'replace')
        for n, d in sorted(set(re.findall(r'(FacilityScada_(\d{8})\.zip)', page))):
            d = dt.datetime.strptime(d, '%Y%m%d').date()
            if d >= new - DAY and {d, d + DAY} & want:  # its hours up to midnight, and the next day's up to 08:00
                jobs.append((day, (n,)))
    for (fn, _), got in zip(jobs, pool(lambda f, x: f(*x), jobs, 4)):
        for (t, code), mwh in got.items():
            if (t.date() >= new) != (fn is day) or t.date() not in want:
                continue
            f = wa_fuel(code)
            steps[t.date()].add(t)
            if f:
                energy[t.date(), f] += mwh
    out = collections.defaultdict(dict)
    for (d, f), mwh in energy.items():
        h = len(steps[d]) * (1 / 12 if d >= new else 0.5)
        if h >= 21.6:
            out[d][f] = mwh / h
    for d, v in out.items():
        v['load'] = sum(v.values()) + roof[d]  # a grid without links to others: what is fed in is what is used
        v['solar'] = v.get('solar', 0) + roof[d]
    return {'AU-WA': dict(out)}


def uy(a, b):
    """ADME prepares a spreadsheet for the days asked for; the hourly one, a month at a time. The last day of a request is not included."""
    m, names = Mean(), ['hydro'] * 4 + ['wind', 'solar', 'thermal', 'biomass', None, None, None, 'load']

    def month(x, y):
        page = text(f'https://pronos.adme.com.uy/gpf.php?fecha_ini={x:%d/%m/%Y}&fecha_fin={y + DAY:%d/%m/%Y}&send=MOSTRAR').decode('utf-8', 'replace')
        file = re.search(r'/cache/\w+_horario\.ods', page)
        if not file:
            raise ValueError(f'ADME has nothing for {x}')
        t = zipfile.ZipFile(io.BytesIO(text(f'https://pronos.adme.com.uy{file[0]}'))).read('content.xml').decode('utf-8')
        t = t[t.index('<table:table '):]
        out = []
        for r in re.findall(r'<table:table-row.*?</table:table-row>', t[:t.index('</table:table>')], re.S):
            d, v = re.search(r'date-value="([\d-]{10})T', r), re.findall(r'office:value="([^"]*)"', r)
            if d and len(v) == len(names) and float(v[-1]) > 0:
                out.append((dt.date.fromisoformat(d[1]), [float(k) for k in v]))
        return out
    for rows in pool(month, list(months(a, b)), 2):
        for d, v in rows:
            if a <= d <= b:
                o = collections.defaultdict(float)
                for k, x in zip(names, v):
                    if k:
                        o[k] += max(0, x)
                for k, x in o.items():
                    m.add(d, k, x)
    return {'UY': m.days(1, 'Etc/GMT+3')}


def cy(a, b):
    """TSOC's archive page, 15 days at a time. The demand column was empty in older years; without cables abroad it is the sum."""
    m = Mean()

    def read(x):
        page = text(f'https://tsoc.org.cy/electrical-system/archive-total-daily-system-generation-on-the-transmission-system/?startdt={x:%d-%m-%Y}&enddt=%2B15days').decode('utf-8', 'replace')
        out, night = [], {}
        for part in page.split('var dateStr = "')[1:]:
            v = re.search(r'\[dateStrFormat, ([^,\]]+), ([^,\]]+), ([^,\]]+), ([^,\]]+), ([^,\]]+)\]', part)
            if v and 'null' not in (v[2], v[3], v[5]) and float(v[5]) > 0:
                w, r, t = float(v[2]), float(v[3]), float(v[5])
                d = dt.date.fromisoformat(part[:10])
                if int(re.search(r'hourStr = "(\d+)', part)[1]) < 4:
                    night[d] = min(r, night.get(d, r))
                out.append((d, w, r, t, (0 if v[4] == 'null' else float(v[4])) or w + r + t))
        # the small plants' level after midnight is not solar, see cy() in src/europe.js
        return [(d, {'wind': w, 'solar': r - min(r, night.get(d, 0)), 'other': min(r, night.get(d, 0)), 'thermal': t, 'load': s}) for d, w, r, t, s in out]
    for rows in pool(read, [(a + i * DAY,) for i in range(0, (b - a).days + 1, 15)], 3):
        for d, v in rows:
            if a <= d <= b:
                for k, x in v.items():
                    m.add(d, k, x)
    return {'CY': m.days(4, 'Asia/Nicosia')}


COES = {'BIOGÁS': 'biomass', 'CARBÓN': 'coal', 'DIESEL': 'oil', 'RESIDUAL': 'oil', 'EÓLICA': 'wind', 'GAS': 'gas', 'NAFTA & GAS REFINERÍA': 'gas', 'HÍDRICO': 'hydro'}


def pe(a, b):
    """COES, half-hourly and a day at a time. The names of solar and bagasse are the wrong way round there: solar is the one that is off at night."""
    def ask(what, x, y):
        q = urllib.parse.urlencode({'fechaInicial': f'{x:%d/%m/%Y}', 'fechaFinal': f'{y:%d/%m/%Y}', 'indicador': 0}).encode()
        for k in range(4):
            try:
                return json.loads(text(f'https://www.coes.org.pe/Portal/portalinformacion/{what}', q))
            except ValueError:  # an error page now and then
                time.sleep(5 * (k + 1))
        raise ValueError(f'COES has nothing for {x}')

    def read(d):
        o = collections.Counter()
        all_ = {s['Name'].strip(): [p['Valor'] or 0 for p in s['Data']] for s in ask('Generacion', d, d)['GraficoTipoCombustible']['Series'] or []}
        if not all_ or min(map(len, all_.values())) < 48:
            return d, None
        sun = min(('BAGAZO', 'SOLAR'), key=lambda n: sum(all_.get(n, [])[:8]))
        for n, v in all_.items():
            f = ('solar' if n == sun else 'biomass') if n in ('BAGAZO', 'SOLAR') else COES.get(n)
            UNKNOWN[n] += f is None
            o[f or 'other'] += sum(v) / len(v)
        return d, dict(o)
    out = {d: v for d, v in pool(read, each_day(a, b), 4) if v}
    m = Mean()
    for j in pool(lambda x, y: ask('Demanda', x, y), list(months(a, b)), 2):
        for p in next((s['Data'] for s in j['Chart']['Series'] if s['Name'] == 'Ejecutado'), []):
            if p['Valor']:
                m.add((dt.datetime.strptime(p['Nombre'], '%Y/%m/%d %H:%M:%S') - dt.timedelta(minutes=30)).date(), 'load', p['Valor'])
    load = m.days(2, 'America/Lima')
    return {'PE': {d: {**v, **load.get(d, {})} for d, v in out.items()}}


NPP = {'THERMAL': 'coal', 'GAS': 'gas', 'NUCLEAR': 'nuclear', 'HYDRO': 'hydro', 'WIND': 'wind', 'SOLAR': 'solar'}


def india(a, b):
    """National Power Portal: a reading every two to four minutes, averaged per hour first, as the readings are unevenly spread."""
    ist, m = dt.timezone(dt.timedelta(hours=5.5)), Mean()

    def read(d):
        s = collections.defaultdict(list)
        for n in (1, 2):
            for r in get(f'https://npp.gov.in/dashBoard/demandmet{n}chartdata', date=str(d)):
                t = dt.datetime.fromtimestamp(r['updated_on'] / 1000, ist)
                f = 'load' if r['name_of_data'] == 'DEMAND MET' else NPP.get(r['name_of_data'].replace(' GENERATION', ''), 'other')
                if t.date() == d and (r['value_of_data'] or -1) >= 0:
                    s[f, t.hour].append(r['value_of_data'])
        return d, s
    for d, s in pool(read, each_day(a, b), 2):
        for (f, _), v in s.items():
            m.add(d, f, sum(v) / len(v))
        for hour in {k[1] for k in s} if s else ():  # a reading of nothing is left out above, and counts as zero
            for f in {k[0] for k in s} - {k[0] for k in s if k[1] == hour}:
                m.add(d, f, 0)
    return {'IN': m.days(1, 'Asia/Kolkata')}


def georgia(a, b):
    """Georgian State Electrosystem: a file every three minutes, kept for about four weeks; the one on each hour is read."""
    F, m, have = {'HydroPP': 'hydro', 'ThermoPP': 'gas', 'WindPP': 'wind', 'SPP': 'solar', 'Moxmareb': 'load'}, Mean(), load('GE')

    def read(d, hour):
        try:
            x = text(f'https://admin.gse.com.ge/storage/uploads/fact/GSE_EXPORT_NEW_PERIOD_03M_{d:%d%m%Y}_{hour:02}00.XML').decode('latin-1')
        except urllib.error.HTTPError:
            return d, {}
        return d, {F[k]: max(0, float(v)) for k, v in re.findall(r"B1='AllGeorg' B2='(\w+)'[^>]*VALUE='([-\d.]+)'", x) if k in F}
    for d, v in pool(read, [(d, i) for (d,) in each_day(max(a, TODAY - 30 * DAY), b) if d not in have for i in range(24)], 4):
        if v.get('load') and 'hydro' in v:
            for f, x in v.items():
                m.add(d, f, x)
    return {'GE': m.days(1, 'Asia/Tbilisi')}


def plain(s):
    """Upper case, without accents."""
    return ''.join(c for c in unicodedata.normalize('NFD', s) if not unicodedata.combining(c)).upper()


def months_of(a, b):
    """[first day, last day] of every month from a to b."""
    out = []
    while a <= b:
        end = min(b, (a.replace(day=1) + dt.timedelta(days=32)).replace(day=1) - DAY)
        out.append((a, end))
        a = end + DAY
    return out


def latvia(a, b):
    """AST's charts, hourly, a month at a time."""
    F, m, z = {'Hidro': 'hydro', 'Siltums': 'thermal', 'Vējš': 'wind', 'Mazās stacijas': 'other', 'Patēriņš': 'load'}, Mean(), zoneinfo.ZoneInfo('Europe/Riga')
    ask = lambda k, x, y: get(f'https://www.ast.lv/en/ajax/charts/{k}s-daily', **{f'{k}sDate': str(x), f'{k}sDateTo': str(y)})
    for s in (s for part in pool(lambda x, y: ask('generation', x, y) + ask('consumption', x, y), months_of(a, b), 2) for s in part):
        for p in s['data'] if s['id'] in F else ():
            if p['y'] is not None:
                m.add(dt.datetime.fromtimestamp(p['x'] / 1000, z).date(), F[s['id']], max(0, p['y']))
    return {'LV': m.days(1, 'Europe/Riga')}


def costa_rica(a, b):
    """ICE: every plant hourly, a day at a time; load every quarter of an hour, a month at a time."""
    base, tz = 'https://apps.grupoice.com/CenceWeb/data/sen/json', 'America/Costa_Rica'
    F = {'HIDROELECTRICA': 'hydro', 'GEOTERMICA': 'geothermal', 'EOLICA': 'wind', 'SOLAR': 'solar', 'TERMICA': 'thermal', 'BAGAZO': 'biomass', 'BIOGAS': 'biomass', 'INTERCAMBIO': None}

    def read(d):
        s, at = collections.defaultdict(float), set()
        for r in get(f'{base}/EnergiaHorariaFuentePlanta', anno=d.year, mes=d.month, dia=d.day).get('data') or []:
            f = F.get(plain(r['fuente']), 'other')
            if f and r['fecha'][:10] == str(d):
                s[f] += max(0, r['dato'] or 0)
                at.add(r['fecha'][11:13])
        return d, {f: v / len(at) for f, v in s.items()} if len(at) >= 22 else {}
    out, m = {d: v for d, v in pool(read, each_day(a, b), 3) if v}, Mean()
    for j in pool(lambda x, y: get(f'{base}/DemandaMW', intervalo=15, inicio=f'{x:%Y%m%d}', fin=f'{y:%Y%m%d}'), months_of(a, b), 2):
        for r in j.get('data') or []:
            if r['MW'] and r['MW'] > 0:
                m.add(dt.date.fromisoformat(r['fechaHora'][:10]), 'load', r['MW'])
    for d, v in m.days(4, tz).items():
        if d in out:
            out[d]['load'] = v['load']
    return {'CR': out}


def bolivia(a, b):
    """CNDC: 96 quarters a day by fuel and by department; -1 is missing. A day with a department below zero has no usable load."""
    F = {'TERMO': 'thermal', 'HIDRO': 'hydro', 'SOLAR': 'solar', 'EOL': 'wind', 'BAGAZO': 'biomass'}

    def read(d):
        ask = lambda k: get(f'https://www.cndc.bo/wp-json/cndc/v1/rt/{k}', fecha=str(d)) or []
        mean = lambda v: (lambda x: sum(x) / len(x) if len(x) >= 87 else None)([i for i in v or [] if i is not None and i != -1])
        o = {F[s['codigo']]: mean(s['valores']) for s in ask('generacion') if s['codigo'] in F}
        use = [mean(s['valores']) for s in ask('demanda') if not re.match('prev|tot', s['codigo'], re.I)]
        return d, {k: max(0, v) for k, v in {**o, 'load': sum(use) if use and None not in use and min(use) > 0 else None}.items() if v is not None}
    out = {d: v for d, v in pool(read, each_day(a, b), 3) if 'hydro' in v and 'thermal' in v}
    for v in out.values():  # Bolivia hardly trades power: demand far from generation is missing a part
        if 'load' in v and not 0.8 < v['load'] / sum(x for k, x in v.items() if k != 'load') < 1.25:
            del v['load']
    return {'BO': out}


def guatemala(a, b):
    """AMM: a reading on each of the 24 hours of a day."""
    F = {'AGUA': 'hydro', 'BIOGAS': 'biomass', 'BIOMASA': 'biomass', 'BIOMASA/CARBON': 'other', 'BUNKER': 'oil', 'DIESEL': 'oil', 'CARBON': 'coal', 'CARBON/PETCOKE': 'coal', 'GAS NATURAL': 'gas',
         'IRRADIACION': 'solar', 'SYNGAN': 'other', 'VAPOR': 'geothermal', 'VIENTO': 'wind', 'DEM SNI': 'load'}

    def read(d):
        s, at = collections.defaultdict(float), set()
        for r in get(f'https://wl12.amm.org.gt/GraficaPW/graficaCombustible?dt={d:%d/%m/%Y}') or []:
            f = F.get(plain(r['tipo'] or ''))
            if f:
                s[f] += max(0, r['potencia'] or 0)
                if f == 'load' and r['potencia']:
                    at.add(r['hora'])
        return d, {f: v / len(at) for f, v in s.items()} if len(at) >= 22 else {}
    return {'GT': {d: v for d, v in pool(read, each_day(a, b), 2) if v}}


def barbados(a, b):
    """The energy ministry's dashboard: a table of 24 hours for each day, sent the day after, or stamped with the day itself for older ones."""
    base = 'https://dataservices.acelerex.com/api'
    key = json.loads(text(f'{base}/authentication', b'{"dashboardId":"barbados","strategy":"jwt-public"}', {'Content-Type': 'application/json'}))['accessToken']
    F = {'monitored solar production': 'solar', 'monitored wind production': 'wind', 'storage discharging': 'storage', 'fossil production': 'thermal', 'net demand': 'load'}

    def read(d):
        q = urllib.parse.urlencode({'name': 'operational-data', '$sort[created_at]': -1, '$limit': 3, 'created_at[$lt]': f'{d + 2 * DAY}T00:00:00Z'})
        for x in json.loads(text(f'{base}/barbados/uploads?{q}', headers={'Authorization': f'Bearer {key}'}))['data']:
            head, *body = x['data']['data']
            body = [r for r in body if r[0].startswith(str(d))]
            if len(body) >= 22:
                cols = {F.get(h.lower().removeprefix('24 hr ').strip()): i for i, h in enumerate(head)}
                return d, {f: sum(max(0, float(r[i] or 0)) for r in body) / len(body) for f, i in cols.items() if f}
        return d, {}
    return {'BB': {d: v for d, v in pool(read, each_day(a, b), 3) if v}}


def mongolia(a, b):
    """The energy ministry's dashboard: 24 hours a day in one flat list, in which objects and lists name their contents by place."""
    F = {'thermal': 'lignite', 'wind': 'wind', 'solar': 'solar', 'hydro': 'hydro', 'battery': 'storage'}

    def read(d):
        flat = json.loads(text(f'https://dashboard.energy.mn/departments/dispatch/overview.data?date={d}').split(b'\n')[0])

        def at(i):
            v = None if i < 0 else flat[i]
            return [at(x) for x in v] if isinstance(v, list) else {flat[int(k[1:])]: at(x) for k, x in v.items()} if isinstance(v, dict) else v
        k = flat.index('hours')
        rows = [h for h in at(next(v[f'_{k}'] for v in flat if isinstance(v, dict) and f'_{k}' in v)) or [] if (h['total'] or 0) > 0 and h['byType']['thermal'] > 0]
        if len(rows) < 22:
            return d, {}
        mean = lambda get: sum(map(get, rows)) / len(rows)
        return d, {**{f: mean(lambda h: h['byType'][k] if f == 'storage' else max(0, h['byType'][k])) for k, f in F.items()}, 'load': mean(lambda h: h['total'])}
    return {'MN': {d: v for d, v in pool(read, each_day(a, b), 3) if v}}


def sri_lanka(a, b):
    """PUCSL: for each plant the 96 quarters of a day added up. The server gives up after half a minute, so four days at a time, one request after the other."""
    src = (OUT.parents[2] / 'src/asia.js').read_text(encoding='utf-8')
    F = {int(i): f for f, ids in re.findall(r"(\w+): '([\d ]+)'", re.search(r'const LK = .*?\}\)', src, re.S).group(0)) for i in ids.split()}

    def read(d):
        q = urllib.parse.urlencode({'dateAggregation': 'day', 'from': d, 'to': min(b, d + 3 * DAY)})
        time.sleep(3)
        return d, get(f'https://gendata.pucsl.gov.lk/api/actual-system-dispatch?{q}')['data']
    out = collections.defaultdict(lambda: collections.defaultdict(float))
    for _, rows in pool(read, each_day(a, b)[::4], 1):
        for r in rows:
            if r['dispatchValueInMW'] is not None:
                d = (dt.datetime.fromisoformat(r['reportTimestamp']) + dt.timedelta(hours=5.5)).date()
                f, v = F.get(r['powerPlantId'], 'other'), r['dispatchValueInMW'] / 96
                out[d][f] += v if f == 'storage' else max(0, v)
    if out and max(out) > dt.date.today() - dt.timedelta(days=12):
        out.pop(max(out))  # the newest day is still coming in, quarter by quarter
    return {'LK': {d: {**v, 'load': sum(v.values())} for d, v in out.items() if a <= d <= b and v.get('hydro', 0) > 0 and 'coal' in v}}


def korea(a, b):
    """KPX (EPSIS): load every five minutes, one day at a time. Generation by fuel is not on this page."""
    m = Mean()

    def read(d):
        time.sleep(0.5)
        s = text('https://epsis.kpx.or.kr/epsisnew/selectEkgeEpsMepRealGridAjax.ajax', data=f'beginDate={d:%Y%m%d}&endDate={d:%Y%m%d}&editYn=N'.encode()).decode('utf-8')
        return d, {t: float(v) for v, t in re.findall(r'c2 = textFormmat\("([\d.]+)".*?"year":"([\d: -]+)"', s, re.S)}
    for d, got in pool(read, each_day(a, b), 2):
        for t, v in got.items():
            if t.startswith(str(d)) and v > 0:
                m.add(d, 'load', v)
    return {'KR': m.days(12, 'Asia/Seoul')}


def thailand(a, b):
    """EGAT's system operator: one figure for the whole system, every minute."""
    def read(d):
        v = [x[1] for x in json.loads(text(f'https://www.sothailand.com/sysgen/api/hist/actual?timestamp={d:%d-%m-%Y}')).get('list') or [] if x[1] > 0]
        return d, {'total': sum(v) / len(v)} if len(v) >= 1300 else {}
    return {'TH': {d: v for d, v in pool(read, each_day(a, b), 3) if v}}


def dominican(a, b):
    """Organismo Coordinador: every plant by the hour, one day at a time. Which plant burns what is listed in src/america.js."""
    src = (OUT.parents[2] / 'src/america.js').read_text(encoding='utf-8')
    fuels = [(f, re.compile(r)) for f, r in re.findall(r"\['(\w+)', '([^']*)'\]", re.search(r'const OC = \[.*?\]\.map', src, re.S).group(0))]
    kinds = {'EOLICA': 'wind', 'SOLAR': 'solar', 'HIDROELECTRICA': 'hydro'}
    plain = lambda s: ''.join(c for c in unicodedata.normalize('NFD', s) if not unicodedata.combining(c)).upper().strip()

    def read(d):
        rows = json.loads(text(f'https://apps.oc.org.do/wsOCWebsiteChart/Service.asmx/GetPostDespachoJSon?Fecha={d:%m/%d/%Y}'))['GetPostDespacho'] or []
        whole = next((r for r in rows if r['CENTRAL'] == 'Total Generado'), {})
        on = [f'H{h}' for h in range(1, 25) if (whole.get(f'H{h}') or 0) > 0]
        out = collections.defaultdict(float)
        for r in rows if len(on) >= 22 else []:
            kind, name = plain(r['GRUPO']), plain(r['CENTRAL'])
            if kind != 'TOTALES':
                out[kinds.get(kind) or next(f for f, x in fuels if x.search(name))] += sum(max(0, r[h] or 0) for h in on) / len(on)
        return d, dict(out)
    return {'DO': {d: v for d, v in pool(read, each_day(a, b), 3) if v}}


def nigeria(a, b):
    """NISO: a form that is opened once and then asked for each day. A row per plant, 24 hours. Which plants are hydro is listed in src/africa.js."""
    hydro = re.compile(re.search(r'const HYDRO = /(.*?)/;', (OUT.parents[2] / 'src/africa.js').read_text(encoding='utf-8')).group(1))
    url, local = 'https://niggrid.org/GenerationProfile2', threading.local()

    def read(d):
        if not hasattr(local, 'form'):
            local.web = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
            local.web.addheaders = [('User-Agent', 'GridTrackr/0.1 (+https://gridtrackr.com)')]
            local.form = dict(re.findall(r'<input type="hidden" name="([^"]+)"[^>]*?value="([^"]*)"', local.web.open(url, timeout=90).read().decode()))
        body = urllib.parse.urlencode({**local.form, 'ctl00$MainContent$txtReadingDate': f'{d:%Y/%m/%d}', 'ctl00$MainContent$btnGetReadings': 'Get Generation'}).encode()
        for k in range(4):
            try:
                s = local.web.open(url, body, timeout=90).read().decode()
                break
            except OSError:
                if k == 3:
                    raise
                time.sleep(5 * (k + 1))
        rows = [[re.sub(r'<[^>]+>', '', c).strip() for c in re.findall(r'<td[^>]*>(.*?)</td>', r, re.S)] for r in re.findall(r'<tr.*?</tr>', s, re.S)]
        rows = [(r[1].upper(), [max(0, float(x.replace(',', '') or 0)) for x in r[2:26]]) for r in rows if len(r) > 25 and r[1]]
        on = [h for h in range(24) if sum(v[h] for _, v in rows) > 0]
        out = {'hydro': 0, 'gas': 0}
        for name, v in rows if len(on) >= 22 else []:
            out['hydro' if hydro.search(name) else 'gas'] += sum(v[h] for h in on) / len(on)
        return d, out if out['gas'] else {}
    return {'NG': {d: v for d, v in pool(read, each_day(a, b), 2) if v}}


def faroe(a, b):
    """SEV: MWh per hour for each kind of plant, a month at a time."""
    F = {'Oil': 'oil', 'Water': 'hydro', 'Wind': 'wind', 'Biogas': 'biomass', 'Solar': 'solar'}
    m = Mean()
    for _, rows in pool(lambda x, y: (x, json.loads(text(f'https://www.sev.fo/api/elproduction/search?type=item&group=motivepower&from={x:%Y%m%d}000000&to={y + DAY:%Y%m%d}000000'))), months(a, b), 2):
        on = {r['date'] for r in rows if r['mwh'] > 0}
        for r in rows:
            d = dt.date.fromisoformat(r['date'][:10])
            if r['date'] in on and a <= d <= b:
                m.add(d, F.get(r['motivepower'], 'other'), r['mwh'])
    return {'FO': m.days(1, 'UTC')}


def mexico(a, b):
    """CENACE shows only today, so its nine regions are read from our own store."""
    out = {}
    for z in ('BCA', 'BCS', 'CEN', 'NES', 'NOR', 'NTE', 'OCC', 'ORI', 'PEN'):
        out |= own(f'zone=MX-{z}', f'MX-{z}', 'America/Mexico_City', 1, 8, 0)(a, b)
    return out


# Statistics Canada's sets: { our fuel: names there }. Definitions as in src/america.js; Saskatchewan has one figure a day.
CANADA = {
    # Alberta: coal, dual fuel and gas as one figure until 2024
    'AB': {'coal': 'COAL', 'thermal': 'DUAL_FUEL', 'gas': 'GAS COGENERATION COMBINED_CYCLE GAS_FIRED_STEAM SIMPLE_CYCLE', 'hydro': 'HYDRO', 'wind': 'WIND', 'solar': 'SOLAR', 'other': 'OTHER', 'load': 'INTERNAL_LOAD'},
    'ON': {'nuclear': 'NUCLEAR_OUTPUT', 'gas': 'GAS_OUTPUT', 'hydro': 'HYDRO_OUTPUT', 'wind': 'WIND_OUTPUT', 'solar': 'SOLAR_OUTPUT', 'biomass': 'BIOFUEL_OUTPUT', 'other': 'OTHER_OUTPUT', 'load': 'ONTARIO_DEMAND'},
    'QC': {'hydro': 'HYDRO', 'wind': 'WIND', 'solar': 'SOLAR', 'thermal': 'THERMAL', 'other': 'OTHER', 'load': 'DEMAND'},
    'SK': {'lignite': 'COAL', 'gas': 'NATURAL_GAS', 'hydro': 'HYDRO', 'wind': 'WIND', 'solar': 'SOLAR', 'other': 'OTHER', 'load': 'SYSTEM_DEMAND'},
    'NB': {'load': 'LOAD'}, 'NS': {'load': 'LOAD'}, 'NL': {'load': 'DEMAND'}, 'PE': {'wind': 'ON_ISL_WIND', 'thermal': 'ON_ISL_FOSSIL', 'load': 'ON_ISL_LOAD'},
    'YT': {'hydro': 'HYDRO', 'thermal': 'THERMAL', 'wind': 'WIND', 'solar': 'SOLAR'},
}


def canada(a, b, only=None):
    """Days go by the province's own clock, which is right; the UTC times beside it are not always."""
    if (b - a).days > 100:  # in pieces: Ontario alone is half a megabyte a day
        out = collections.defaultdict(dict)
        for (d,) in each_day(a, b)[::90]:
            for z, days in canada(d, min(d + 89 * DAY, b), only).items():
                out[z].update(days)
        return out
    out = {}
    for p, names in CANADA.items():
        if only and p != only:
            continue
        code, of = 'YK' if p == 'YT' else p, {n: f for f, ns in names.items() for n in ns.split()}
        if p == 'YT':
            of['TOTAL'] = 'total'
        size = 5 if p == 'ON' else 10 if p == 'AB' else 31

        def read(d):  # each answer stops an hour before its end, so the pieces overlap by a day
            url = (f'https://api.statcan.gc.ca/hfed-dehf/sdmx/rest/data/CCEI,DF_HFED_{code},1.0/.CA_{code}.{"" if p == "ON" else "_Z"}.{"+".join(of)}'
                   f'?startPeriod={d}&endPeriod={d + (size + 1) * DAY}&dimensionAtObservation=AllDimensions&format=csv')
            for k in range(4):
                try:
                    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}), timeout=120) as r:
                        return [((r['COUNTERPART_AREA'], r['ENERGY_FLOWS'], r['TIME_PERIOD']), (r['DATETIME_LOCAL'], float(r['OBS_VALUE']))) for r in csv.DictReader(io.StringIO(r.read().decode('utf-8'))) if r['OBS_VALUE']]
                except urllib.error.HTTPError as e:
                    if e.code == 404:  # nothing for these days
                        return []
                    if k == 3:
                        raise
                except (urllib.error.URLError, TimeoutError, ConnectionError):
                    if k == 3:
                        raise
                time.sleep(5 * (k + 1))
        # each reading once (the pieces overlap), then the mean of every hour, then the sum of the stations
        seen = {}
        for rows in pool(read, each_day(a, b + DAY)[::size], 3):
            seen.update(rows)
        if p == 'YT':  # now and then one fuel is far off: then the fuels do not add up to the total beside them
            parts = collections.defaultdict(lambda: [0, 0])
            for (_, what, at), (_, v) in seen.items():
                parts[at][what == 'TOTAL'] += v
            seen = {k: v for k, v in seen.items() if k[1] != 'TOTAL' and parts[k[2]][1] and 0.8 < parts[k[2]][0] / parts[k[2]][1] < 1.25}
        hourly = collections.defaultdict(list)
        for (where, what, _), (at, v) in seen.items():
            hourly[at[:13], what, where].append(v)
        sums = collections.defaultdict(float)
        for (at, what, _), v in hourly.items():
            sums[at, of[what]] += max(0, sum(v) / len(v))
        if p == 'YT':
            for at in {h for h, _ in sums}:
                sums.setdefault((at, 'solar'), 0.0)  # left out at night
        days, need = collections.defaultdict(lambda: collections.defaultdict(list)), {'SK': 1, 'YT': 18}.get(p, 22)  # Yukon leaves out some hours on most days
        for (at, f), v in sums.items():
            days[dt.date.fromisoformat(at[:10])][f].append(v)
        got = {d: {f: sum(v) / len(v) for f, v in x.items() if len(v) >= need} for d, x in days.items() if a <= d <= b}
        main_ones = [f for f in names if f in ('gas', 'hydro', 'wind', 'nuclear') or (p, f) == ('YT', 'thermal')]  # without these a day's generation would be far too low
        for d, x in list(got.items()):
            if any(f not in x for f in main_ones):
                got[d] = {'load': x['load']} if 'load' in x else {}
        out[f'CA-{p}'] = {d: x for d, x in got.items() if x}
    return out


def edf(zone, name, tz, per_hour):
    """The French places outside the mainland's grid: EDF's hourly file for 2019 to 2024, then the live figures we keep ourselves."""
    live = dt.date(2026, 12, 28)
    F = {'thermique_mw': 'thermal' if zone == 'RE' else 'oil', 'bagasse_charbon_mw': 'thermal', 'hydraulique_mw': 'hydro', 'micro_hydraulique_mw': 'hydro', 'photovoltaique_mw': 'solar',
         'eolien_mw': 'wind', 'bioenergies_mw': 'biomass', 'geothermie_mw': 'geothermal', 'production_totale_mw': 'load'}

    def read(a, b):
        out = {}
        if a < dt.date(2025, 1, 1):
            m = Mean()
            url = f'https://opendata-corse.edf.fr/data-fair/api/v1/datasets/production-d-electricite-par-filiere-et-couts-de-production-au-pas-horaire-{name}/lines?size=10000'
            while url:
                j = get(url)
                for r in j['results']:
                    d, o = dt.date.fromisoformat(r['date_heure'][:10]), collections.defaultdict(float)  # marked UTC, but it is local time: solar peaks at 12 everywhere
                    for k, f in F.items():
                        if r.get(k) is not None:
                            o[f] += max(0, r[k])
                    if a <= d <= b:
                        for f, v in o.items():
                            m.add(d, f, v)
                url = j.get('next')
            out = m.days(1, tz)
        if b >= live and zone != 'MQ':  # Martinique's live solar is stuck, see src/europe.js
            out |= own(f'zone={zone}', zone, tz, per_hour, 8, 0)(max(a, live), b)[zone]
        return {zone: out}
    return read


def lt(a, b):
    """Litgrid's open data, hourly since 2023; it stopped being filled during 2026. From 27 December 2026 the live figures we keep ourselves."""
    z, m, live = zoneinfo.ZoneInfo('Europe/Vilnius'), Mean(), dt.date(2026, 12, 27)
    if a < dt.date(2026, 10, 13):
        for n, k in (('gamyba/106', 'wind'), ('gamyba/102', 'solar'), ('gamyba/105', 'hydro'), ('gamyba/104', 'thermal'), ('gamyba/103', 'other'), ('gamyba/101', 'storage'), ('vartojimas/203', 'load')):
            for r in get(f'https://openapi.litgrid.eu/v1/kategorijos/{n}'):
                d = dt.datetime.fromisoformat(r['utc']).replace(tzinfo=UTC).astimezone(z).date()
                if a <= d <= b and r['value'] is not None:
                    m.add(d, k, float(r['value']))
    out = {d: v for d, v in m.days(1, 'Europe/Vilnius').items() if 'wind' in v and 'thermal' in v}
    if b >= live:
        out |= own('zone=LT', 'LT', 'Europe/Vilnius', 4, 8, 0)(max(a, live), b)['LT']
    return {'LT': out}


def off():
    """Countries switched off in public/js/off.js."""
    s = (OUT.parents[1] / 'js/off.js').read_text(encoding='utf-8')
    return set(re.findall(r"'(\w+)'", re.search(r'OFF = \[(.*?)\]', s).group(1)))


# reader, first day. Fingrid allows one request every two seconds and 10,000 a day per key; the live site uses the same key, hence the pause of 7 seconds.
def rs(a, b):
    """EMS answers one day at a time. In October both hours of the clock change are in one figure; the hour skipped in March is left out."""
    out = {}
    for i in range((b - a).days + 1):
        d = a + i * DAY
        got = get(f'https://transparency.ems.rs/balanceareaprofile/aload/get_results.php?day={d}')
        time.sleep(0.4)
        if not got or not got[0] or 'time' in got[0]:
            continue
        v = {int(k[1:]): float(x) for k, x in got[0].items() if x is not None}
        n = hours(d, 'Europe/Belgrade')
        if n == 23:
            v.pop(3, None)
        v = {k: x for k, x in v.items() if x > 0}
        if len(v) >= 22:
            out[d] = {'load': sum(v.values()) / (n if len(v) >= min(n, 24) else len(v))}
    return {'RS': out}


def me(a, b):
    """CGES answers one day at a time: 24 hours of twelve readings and their average."""
    out = {}
    for i in range((b - a).days + 1):
        d = a + i * DAY
        got = get(f'https://cges.me/en/wp-json/cges/v1/scada-chart-data?date={d}').get('ostvarena') or []
        time.sleep(0.4)
        v = [float(x) for r in got for x in r[:12] if x is not None and float(x) > 0]
        if len(v) >= 260:
            out[d] = {'load': sum(v) / len(v)}
    return {'ME': out}


REN = {'Consumption': 'load', 'Hydro': 'hydro', 'Solar': 'solar', 'Wind': 'wind', 'Natural Gas': 'gas', 'Other Thermal': 'other', 'Biomass': 'biomass', 'Coal': 'coal', 'Wave': 'other', 'Battery Injection': 'storage'}


def pt(a, b):
    """REN, mainland Portugal, one day at a time: MW per quarter of an hour (92 or 100 of them when the clocks change)."""
    def day(d):
        time.sleep(0.2)
        try:
            j = json.loads(text(f'https://servicebus.ren.pt/datahubapi/electricity/ElectricityProductionBreakdownDaily?culture=en-US&date={d}', headers={'Accept': '*/*'}).decode('utf-8-sig'))
        except urllib.error.HTTPError as e:
            if e.code == 404:  # not out yet
                return d, None
            raise
        n, v = 4 * hours(d, 'Europe/Lisbon'), {}
        for s in j['series']:
            x = [q for q in s['data'] if q is not None]
            if s['name'] in REN and len(x) >= 0.9 * n:
                v[REN[s['name']]] = v.get(REN[s['name']], 0) + sum(x) / len(x)
        return d, v if v.get('load', 0) > 0 and 'hydro' in v else None
    return {'PT': {d: v for d, v in pool(day, [(a + i * DAY,) for i in range((b - a).days + 1)], 3) if v}}


REE = {'Hydro': 'hydro', 'Wind': 'wind', 'Solar photovoltaic': 'solar', 'Thermal solar': 'solar', 'Biofuels': 'biomass', 'Nuclear': 'nuclear', 'Coal': 'coal', 'Combined cycle': 'gas', 'Steam turbine': 'gas', 'Fuel + Gas': 'oil',
       'Cogeneration': 'other', 'Non-renewable waste': 'other', 'Renewable waste': 'other', 'Other renewables': 'other', 'Pumping turbine': 'pumped_storage', 'Battery delivery': 'storage', 'Demand at busbars': 'load'}


def es(a, b):
    """Red Eléctrica's daily balance of mainland Spain, MWh per day, a year at a time."""
    out = {}
    while a <= b:
        end = min(b, dt.date(a.year, 12, 31))
        got, seen = {}, collections.defaultdict(float)
        for group in get(f'https://apidatos.ree.es/en/datos/balance/balance-electrico?start_date={a}T00:00&end_date={end}T23:59&time_trunc=day&geo_trunc=electric_system&geo_limit=peninsular&geo_ids=8741')['included']:
            for x in group['attributes']['content']:
                for v in x['attributes']['values']:
                    d = dt.date.fromisoformat(v['datetime'][:10])
                    if x['type'] in REE and v['value'] is not None:
                        day = got.setdefault(d, {})
                        day[REE[x['type']]] = day.get(REE[x['type']], 0) + v['value'] / hours(d, 'Europe/Madrid')
                        if REE[x['type']] not in ('load', 'pumped_storage', 'storage'):
                            seen[d] += v['value']
                    elif x['type'] == 'Total generation' and v['value']:
                        seen[d] -= v['value']
                    elif x['type'] not in REE and not re.search('generation|consumption|charging|balance|link', x['type']):
                        raise ValueError(f"REE: unknown {x['type']}")
        for d, v in got.items():
            if abs(seen[d]) > 2000:
                print('ES', d, 'left out: groups and total differ by', round(seen[d]), 'MWh', flush=True)
            elif d <= end and 'load' in v and 'nuclear' in v:  # a long answer also has today, which is not over
                out[d] = {k: max(0, x) for k, x in v.items()}
        a = end + DAY
        time.sleep(1)
    return {'ES': out}


def sk(a, b):
    """OKTE's metered consumption, MWh per quarter of an hour: final figures, else the month's, else the first ones, out the next day."""
    out = {}
    for x, y in months(a, b):
        for kind in ('final', 'monthly', 'preliminarydaily'):
            if all(x + i * DAY in out for i in range((y - x).days + 1)):
                break
            for r in get(f'https://iszo.okte.sk/api/v1/SystemImbalance?evaluationtype={kind}&datefrom={x}&dateto={y}'):
                d, v = dt.date.fromisoformat(r['date'][:10]), [p['tmc'] for p in r['periods'] if p['tmc']]
                if d not in out and len(v) == 4 * hours(d, 'Europe/Bratislava'):
                    out[d] = {'load': sum(v) / len(v) * 4}
            time.sleep(0.5)
    return {'SK': out}


def it_zones(a, b):
    """Generation by fuel and load, as Terna sends them to ENTSO-E. The site's own store fills up towards the past, so every run also reads up to 200 days before the first one there is, back to 2021, when these zones began."""
    out, start = {}, dt.date(2021, 1, 1)
    for z in ('NORD', 'CNOR', 'CSUD', 'SUD', 'CALA', 'SICI', 'SARD'):
        name = f'IT-{z}'
        read = own(f'zone={name}', name, 'Europe/Rome', 1, 8, 0)
        out |= read(a, b)
        first = min((dt.date.fromisoformat(str(d)) for d in load(name)), default=a) if (OUT / f'{name}.json').exists() else a
        if first > start:
            out[name] = {**read(max(start, first - 200 * DAY), first - DAY)[name], **out[name]}
    return out


SOURCES = {'DE': (de, dt.date(2018, 1, 1)), 'LU': (lambda a, b: de(a, b, 'LU'), dt.date(2018, 1, 1)), 'AT': (lambda a, b: de(a, b, 'AT'), dt.date(2018, 1, 1)), 'FR': (fr, dt.date(2018, 1, 1)), 'BE': (be, dt.date(2020, 1, 1)),
           'GB': (gb, dt.date(2018, 1, 1)), 'DK': (dk, dt.date(2018, 1, 1)), 'IE': (ie, dt.date(2023, 1, 1)),
           'FI': (own('zone=FI', 'FI', 'Europe/Helsinki', 20, 5, 7), dt.date(2018, 1, 1)), 'US': (own('country=US', 'US', 'America/New_York', 1, 8, 0), dt.date(2019, 1, 1)),
           'US-REGIONS': (us_regions, dt.date(2019, 1, 1)), 'BR': (br, dt.date(2018, 1, 1)), 'AU': (au, dt.date(2018, 1, 1)),
           'TW': (own('zone=TW', 'TW', 'Asia/Taipei', 6, 8, 0), dt.date(2026, 12, 27)),  # Taiwan only from the day we began to store it
           'AU-WA': (wa, dt.date(2020, 11, 4)), 'UY': (uy, dt.date(2019, 1, 1)), 'CY': (cy, dt.date(2018, 1, 1)), 'PE': (pe, dt.date(2018, 1, 1)),
           'LV': (latvia, dt.date(2018, 1, 1)), 'CR': (costa_rica, dt.date(2018, 1, 1)), 'BO': (bolivia, dt.date(2024, 3, 1)), 'GT': (guatemala, dt.date(2025, 7, 1)), 'BB': (barbados, dt.date(2023, 3, 10)),
           'MN': (mongolia, dt.date(2024, 1, 1)), 'LK': (sri_lanka, dt.date(2024, 1, 1)), 'KR': (korea, dt.date(2018, 1, 1)), 'CA': (canada, dt.date(2023, 6, 1)),
           'TH': (thailand, dt.date(2024, 8, 1)), 'DO': (dominican, dt.date(2018, 1, 1)), 'NG': (nigeria, dt.date(2023, 1, 1)), 'FO': (faroe, dt.date(2022, 1, 1)),
           # only today is shown, so from the day we began to store them
           'MX': (mexico, dt.date(2026, 12, 29)), 'PR': (own('zone=PR', 'PR', 'America/Puerto_Rico', 6, 8, 0), dt.date(2026, 12, 29)),
           'PH': (own('zone=PH', 'PH', 'Asia/Manila', 12, 8, 0), dt.date(2026, 12, 30)),
           'RS': (rs, dt.date(2020, 12, 16)), 'ME': (me, dt.date(2025, 12, 1)), 'SK': (sk, dt.date(2018, 1, 1)), 'IT-ZONES': (it_zones, dt.date(2021, 1, 1)),
           'PT': (pt, dt.date(2018, 1, 1)), 'ES': (es, dt.date(2018, 1, 1)),
           'TR': (own('zone=TR', 'TR', 'Europe/Istanbul', 4, 8, 0), dt.date(2026, 12, 28)),
           'AX': (own('zone=AX', 'AX', 'Europe/Helsinki', 4, 8, 0), dt.date(2026, 12, 28)), 'EC': (own('zone=EC', 'EC', 'America/Guayaquil', 2, 8, 0), dt.date(2026, 12, 28)),
           'PA': (own('zone=PA', 'PA', 'America/Panama', 6, 8, 0), dt.date(2026, 12, 28)), 'NI': (own('zone=NI', 'NI', 'America/Managua', 1, 8, 0), dt.date(2026, 12, 28)),
           'IN': (india, dt.date(2025, 9, 11)), 'GE': (georgia, dt.date(2026, 11, 28)),
           'RE': (edf('RE', '974', 'Indian/Reunion', 12), dt.date(2019, 1, 1)), 'GP': (edf('GP', 'guadeloupe', 'America/Guadeloupe', 12), dt.date(2019, 1, 1)),
           'GF': (edf('GF', 'guyane', 'America/Cayenne', 12), dt.date(2019, 1, 1)), 'MQ': (edf('MQ', 'martinique', 'America/Martinique', 12), dt.date(2019, 1, 1)),
           'COR': (edf('COR', 'corse', 'Europe/Paris', 4), dt.date(2019, 1, 1)),
           'NO': (no, dt.date(2018, 1, 1)),
           'SE': (esett({'SE1': '10Y1001A1001A44P', 'SE2': '10Y1001A1001A45N', 'SE3': '10Y1001A1001A46L', 'SE4': '10Y1001A1001A47J'}), dt.date(2018, 1, 1)),
           'IT': (own('zone=IT', 'IT', 'Europe/Rome', 1, 8, 0), dt.date(2020, 1, 1)),
           'EE': (ee, dt.date(2018, 1, 1)), 'PL': (pl, dt.date(2024, 6, 14)), 'CZ': (cz, dt.date(2018, 1, 1)), 'HU': (hu, dt.date(2018, 1, 1)), 'SI': (si, dt.date(2018, 1, 1)), 'BG': (bg, dt.date(2023, 1, 1)), 'LT': (lt, dt.date(2023, 1, 1)),
           # these show only the current figures, so their history starts when we began to store them
           'RO': (ro, dt.date(2018, 1, 1)), 'HR': (own('zone=HR', 'HR', 'Europe/Zagreb', 6, 8, 0), dt.date(2026, 12, 28)),
           'BA': (ba, dt.date(2020, 1, 1))}
FILES = {'IT-ZONES': 'IT-NORD', 'CA': 'CA-ON', 'MX': 'MX-CEN', 'DE': 'DE', 'LU': 'LU', 'AT': 'AT', 'FI': 'FI', 'US': 'US', 'US-REGIONS': 'US-TEX', 'BR': 'BR', 'AU': 'AU-NSW1', 'TW': 'TW', 'FR': 'FR', 'BE': 'BE', 'GB': 'GB-GBN', 'DK': 'DK1', 'IE': 'IE', 'NO': 'NO1', 'SE': 'SE1',
         **{c: c for c in ('EE', 'PL', 'CZ', 'HU', 'SI', 'BG', 'LT', 'RO', 'BA', 'IT', 'AU-WA', 'UY', 'CY', 'PE', 'IN', 'GE', 'LV', 'CR', 'BO', 'GT', 'BB', 'MN', 'LK', 'KR', 'TH', 'DO', 'NG', 'FO', 'PR', 'PH', 'RS', 'ME', 'PT', 'ES', 'SK', 'TR', 'AX', 'EC', 'PA', 'NI', 'HR', 'RE', 'GP', 'GF', 'MQ', 'COR')}}

# Read in full every day: our own store of Italy still fills with older months. Saved once two years are in.
WHOLE = {'IT'}


# Days on which the source itself is wrong: whole groups of plants are missing while load goes on as usual. No figure is better than one that is far too low.
BR_WRONG = ('2018-08-25', '2026-01-16', '2026-02-13', '2026-03-07', '2026-05-09')  # nearly all wind and part of the solar
WRONG = {'BR': BR_WRONG, 'BR-NE': BR_WRONG, 'BR-SE': BR_WRONG, 'US-CAL': ('2024-11-02',), 'US-FLA': ('2023-11-01',), 'US-SW': ('2026-04-04',), 'LU': ('2018-11-30',), 'BA': ('2021-03-28', '2021-03-29')}


def load(zone):
    p = OUT / f'{zone}.json'
    if not p.exists():
        return {}
    j = json.loads(p.read_text())
    first = dt.date.fromisoformat(j['first'])
    cols = {**j['series'], 'load': j['load']}
    return {first + i * DAY: {k: v[i] for k, v in cols.items() if v[i] is not None} for i in range(len(j['load']))}


def save(zone, days):
    days = {d: v for d, v in days.items() if (zone in ('KR', 'PH', 'RS', 'ME', 'SK') or zone.startswith(('CA-', 'IT-')) or any(k != 'load' for k in v)) and str(d) not in WRONG.get(zone, ()) and (zone != 'FI' or 'nuclear' in v)
            and not (zone[:2] in ('SE', 'NO') and v.get('load', 999) < 50)}  # Finland never runs without nuclear: then its measurements are missing
    if not days:
        return
    first, last = min(days), max(days)
    span = [first + i * DAY for i in range((last - first).days + 1)]
    keys = sorted({k for v in days.values() for k in v} - {'load'})
    col = lambda k: [None if days.get(d, {}).get(k) is None else round(days[d][k]) for d in span]
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f'{zone}.json').write_text(json.dumps({'first': str(first), 'series': {k: col(k) for k in keys}, 'load': col('load')}, separators=(',', ':')))
    print(zone, first, last, len(days), 'days,', len(span) - len(days), 'missing', keys, flush=True)


def main(args):
    failed = []
    for c in [x for x in args if x in SOURCES] or list(SOURCES):
        if c.split('-')[0] in off():
            continue
        fn, first = SOURCES[c]
        full = '--full' in args or c in WHOLE
        if not full and (TODAY - first).days > 40 and not (OUT / f'{FILES[c]}.json').exists():
            continue  # needs its full history first; a few weeks alone would give misleading yearly averages
        try:
            for zone, days in fn(first if full else max(first, TODAY - (12 if c in ('LK', 'RS', 'ME', 'PT') else 40) * DAY), TODAY - DAY).items():
                if c in WHOLE and len(days) < 730:
                    continue
                save(zone, {**({} if full else load(zone)), **days})
        except Exception as e:  # one source being down must not stop the others
            failed.append(c)
            print(c, 'failed:', repr(e), file=sys.stderr, flush=True)
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
