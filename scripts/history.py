"""Daily averages per zone, for the month, year and all-years views: public/data/history/<zone>.json

    python scripts/history.py                 bring every zone up to date (re-reads the last 40 days)
    python scripts/history.py --full DE FR    build those countries from their first day

A day is the zone's own calendar day. Values are average MW over that day; today and half-published days are left out.
Format: { "first": "2018-01-01", "series": { fuel: [MW or null, ...] }, "load": [...] }, one value per day.
Standard library only. Fuel names and definitions match src/sources.js.
"""
import collections
import concurrent.futures
import datetime as dt
import io
import json
import os
import pathlib
import re
import sys
import time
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
    for r in get(f'{base}/ods003/exports/json', select='avg(eliagridload) as p,count(eliagridload) as n', group_by="date_format(datetime, 'yyyy-MM-dd') as d", **q):
        d = dt.date.fromisoformat(r['d'])
        if d in out and r['p'] is not None and r['n'] >= 84:
            out[d]['load'] = r['p']
    return {'BE': out}


def gb_load(a, b):
    m = Mean()
    for y in range(a.year, b.year + 1):
        for r in get('https://data.elexon.co.uk/bmrs/api/v1/demand/outturn/stream', settlementDateFrom=max(a, dt.date(y, 1, 1)), settlementDateTo=min(b, dt.date(y, 12, 31))):
            m.add(dt.date.fromisoformat(r['settlementDate']), 'load', r['initialDemandOutturn'])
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
    m = Mean()
    half = collections.defaultdict(float)
    for by in pool(one, list(months(a, b)), 5):
        for (d, p, f), v in by.items():
            half[d, p, fuels[f]] += v
    for (d, p, f), v in half.items():
        m.add(dt.date.fromisoformat(d), f, v)
    out = m.days(2, 'Europe/London')
    for d, v in gb_load(a, b).items():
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
            d = get(f'https://gridtrackr.com/api/power?{query}', **{'from': f'{t:%Y-%m-%dT%H:00Z}', 'to': f'{u:%Y-%m-%dT%H:00Z}'})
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
        d = get(f'https://gridtrackr.com/api/power?zone=US-{r}&daily=1', **{'from': f'{u}T00:00Z', 'to': f'{v + DAY}T00:00Z'})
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


# reader, first day. Fingrid allows 10 requests a minute, hence the pause of 7 seconds.
SOURCES = {'DE': (de, dt.date(2018, 1, 1)), 'LU': (lambda a, b: de(a, b, 'LU'), dt.date(2018, 1, 1)), 'FR': (fr, dt.date(2018, 1, 1)), 'BE': (be, dt.date(2020, 1, 1)),
           'GB': (gb, dt.date(2018, 1, 1)), 'DK': (dk, dt.date(2018, 1, 1)), 'IE': (ie, dt.date(2023, 1, 1)),
           'FI': (own('zone=FI', 'FI', 'Europe/Helsinki', 20, 5, 7), dt.date(2018, 1, 1)), 'US': (own('country=US', 'US', 'America/New_York', 1, 8, 0), dt.date(2019, 1, 1)),
           'US-REGIONS': (us_regions, dt.date(2019, 1, 1)), 'BR': (br, dt.date(2018, 1, 1)), 'AU': (au, dt.date(2018, 1, 1)),
           'TW': (own('zone=TW', 'TW', 'Asia/Taipei', 6, 8, 0), dt.date(2026, 12, 27))}  # Taiwan only from the day we began to store it
FILES = {'DE': 'DE', 'LU': 'LU', 'FI': 'FI', 'US': 'US', 'US-REGIONS': 'US-TEX', 'BR': 'BR', 'AU': 'AU-NSW1', 'TW': 'TW', 'FR': 'FR', 'BE': 'BE', 'GB': 'GB-GBN', 'DK': 'DK1', 'IE': 'IE'}


def load(zone):
    p = OUT / f'{zone}.json'
    if not p.exists():
        return {}
    j = json.loads(p.read_text())
    first = dt.date.fromisoformat(j['first'])
    cols = {**j['series'], 'load': j['load']}
    return {first + i * DAY: {k: v[i] for k, v in cols.items() if v[i] is not None} for i in range(len(j['load']))}


def save(zone, days):
    days = {d: v for d, v in days.items() if any(k != 'load' for k in v)}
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
    full = '--full' in args
    failed = []
    for c in [x for x in args if x in SOURCES] or list(SOURCES):
        fn, first = SOURCES[c]
        if not full and (TODAY - first).days > 40 and not (OUT / f'{FILES[c]}.json').exists():
            continue  # needs its full history first; a few weeks alone would give misleading yearly averages
        try:
            for zone, days in fn(first if full else max(first, TODAY - 40 * DAY), TODAY - DAY).items():
                save(zone, {**({} if full else load(zone)), **days})
        except Exception as e:  # one source being down must not stop the others
            failed.append(c)
            print(c, 'failed:', repr(e), file=sys.stderr, flush=True)
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
