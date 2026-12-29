"""Readers for European places by month: AL MD ME MK MT RS SK (Eurostat), NL (Statistics Netherlands), XK (Kosovo Agency of Statistics); by day: CH (Swiss Federal Office of Energy).

python -X utf8 europe.py [ES NL ...]   prints a summary

Eurostat lets its figures be reused, also commercially, for EU members and candidate countries, not for Kosovo.
Generation is net. Load is what is left of generation and net imports after pumping, so grid losses are in it.
"""
import datetime as dt, json, sys, time, urllib.error, urllib.request, zoneinfo

UA = 'GridTrackr/0.1 (+https://gridtrackr.com)'
FIRST = '2018-01'
EU = 'AL MD ME MK MT RS SK'.split()


def fetch(url, data=None, tries=3):
    for n in range(tries):
        time.sleep(0.5 if n == 0 else 10 * n)
        try:
            return json.loads(urllib.request.urlopen(urllib.request.Request(url, data, {'User-Agent': UA, 'Content-Type': 'application/json'}), timeout=90).read().decode('utf-8-sig'))
        except urllib.error.HTTPError as e:
            if e.code < 500 or n == tries - 1:
                raise
        except (urllib.error.URLError, OSError):
            if n == tries - 1:
                raise


def number(m):
    return int(m[:4]) * 12 + int(m[5:]) - 1


def result(gen, load, source):
    """gen: {month: {fuel: MWh}}, load: {month: MWh}, all months in a row from the first one."""
    known = sorted(set(gen) | set(load))
    if not known:
        raise ValueError('no figures at all')
    months = [f'{k // 12}-{k % 12 + 1:02d}' for k in range(number(known[0]), number(known[-1]) + 1)]
    fuels = sorted({f for g in gen.values() for f, v in g.items() if v})
    return {'step': 'month', 'first': months[0], 'unit': 'MWh', 'series': {f: [gen[m].get(f, 0) if m in gen else None for m in months] for f in fuels},
            'load': [load.get(m) for m in months], 'load_is': 'generation plus imports, minus exports and pumping', 'source': source}


# ---------- Eurostat ----------
FUEL = {'N9000': 'nuclear', 'C0000': 'coal', 'G3000': 'gas', 'O4000XBIO': 'oil', 'CF_R': 'biomass', 'CF_NR_OTH': 'other', 'RA200': 'geothermal', 'RA400': 'solar', 'RA500_5160': 'other', 'X9900': 'other'}
LIGNITE = {'ME', 'MK', 'RS'}  # their power stations burn nothing but lignite


def cells(table, geo, dim):
    d = fetch(f'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/{table}?format=JSON&unit=GWH&sinceTimePeriod={FIRST}&geo={geo}')
    names = {k: sorted(d['dimension'][k]['category']['index'], key=d['dimension'][k]['category']['index'].get) for k in d['id']}
    out = {}
    for n, v in d['value'].items():
        n, at = int(n), {}
        for k, size in zip(reversed(d['id']), reversed(d['size'])):
            at[k], n = names[k][n % size], n // size
        out.setdefault(at['time'], {})[at[dim]] = v
    return out


def eurostat(geo):
    def read(old, full):
        gen, load, whole = {}, {}, {}
        for m, x in cells('nrg_cb_pem', geo, 'siec').items():
            g = {}
            for code, f in FUEL.items():
                g[f] = g.get(f, 0) + max(0, x.get(code) or 0) * 1000
            v = lambda code: (x.get(code) or 0) * 1000
            g['solar'] = max(v('RA400'), v('RA410') + v('RA420'))
            g['pumped_storage'], g['hydro'] = v('RA130'), v('RA100') - v('RA130')
            if geo == 'PT' and abs(v('RA310') + v('RA320') - v('RA300')) < 1000:  # the only one here with wind at sea
                g['wind_onshore'], g['wind_offshore'] = v('RA310'), v('RA320')
            else:
                g['wind'] = v('RA300')
            total = v('TOTAL')
            if not total:
                continue
            if abs(sum(g.values()) - total) > max(0.01 * total, 2000):  # an incomplete split
                print('   ', geo, m, 'left out: fuels', round(sum(g.values())), 'total', round(total))
                continue
            if geo in LIGNITE:
                g['lignite'] = g.pop('coal')
            gen[m], whole[m] = g, total
        for m, x in cells('nrg_cb_em', geo, 'nrg_bal').items():
            if m in whole and x.get('IMP') is not None and x.get('EXP') is not None:
                load[m] = whole[m] + (x['IMP'] - x['EXP'] - (x.get('TI_EHG_EPS') or 0)) * 1000
                own = ((x.get('AIM') or 0) + (x.get('DL') or 0)) * 1000  # Eurostat's own: what reaches the market, plus losses
                if x.get('AIM') and x.get('DL') is not None and abs(own - load[m]) > 0.02 * own:
                    print('   ', geo, m, 'load left out:', round(load[m] / 1000), 'against', round(own / 1000))
                    del load[m]
        return result(gen, load, 'https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_pem')
    return read


# ---------- Netherlands: CBS, table 84575NED, in GWh ----------
def nl(old, full):
    col = {'Kernenergie_4': 'nuclear', 'Kolen_6': 'coal', 'Olieproducten_7': 'oil', 'Aardgas_8': 'gas', 'Biomassa_9': 'biomass', 'OverigeBrandstoffenNietHernieuwbaar_10': 'other',
           'Waterkracht_11': 'hydro', 'WindenergieOpLand_13': 'wind_onshore', 'WindenergieOpZee_14': 'wind_offshore', 'Zonnestroom_15': 'solar', 'OverigeBronnen_16': 'other'}
    gen, load = {}, {}
    rows = fetch("https://opendata.cbs.nl/ODataApi/odata/84575NED/TypedDataSet?$format=json&$filter=Perioden%20ge%20'2018'")['value']
    for r in rows:
        y, kind, m = r['Perioden'][:4], r['Perioden'][4:6], r['Perioden'][6:]
        if kind != 'MM':
            continue
        t, total, g = f'{y}-{m}', r['NettoProductieTotaal_3'], {}
        for c, f in col.items():
            g[f] = g.get(f, 0) + (r[c] or 0) * 1000
        if total and abs(sum(g.values()) / 1000 - total) <= 0.01 * total:
            gen[t] = g
        elif total:
            print('    NL', t, 'left out: fuels', sum(g.values()) / 1000, 'total', total)
        if r['NettoVerbruikBerekend_30'] is not None and r['Distributieverliezen_29'] is not None:
            load[t] = (r['NettoVerbruikBerekend_30'] + r['Distributieverliezen_29']) * 1000
    return result(gen, load, 'https://opendata.cbs.nl/statline/#/CBS/nl/dataset/84575NED/table')


# ---------- Kosovo: the statistics agency, gross generation in GWh; both power stations burn lignite ----------
def xk(old, full):
    url = 'https://askdata.rks-gov.net/api/v1/en/ASKdata/Energy/Monthly%20indicators/tab01.px'
    d = fetch(url, json.dumps({'query': [], 'response': {'format': 'json-stat2'}}).encode())
    (a, b), index = d['id'], {k: d['dimension'][k]['category'] for k in d['id']}
    names = [index[a]['label'][k] for k in sorted(index[a]['index'], key=index[a]['index'].get)]
    times = [index[b]['label'][k] for k in sorted(index[b]['index'], key=index[b]['index'].get)]
    at = lambda name, j: d['value'][names.index(name) * len(times) + j]
    gen, load = {}, {}
    for j, t in enumerate(times):
        m = f"{t[:4]}-{t.replace('M', '')[-2:]}"  # one month is written 202308
        g = {'lignite': at('Gross Production from Power Plants', j), 'hydro': at('Gross Production from Hydropower Plants', j), 'renewable': at('Gross Production from Wind and Solar', j)}
        if any(v is None for v in g.values()):
            continue
        gen[m] = {f: v * 1000 for f, v in g.items()}
        whole = at('Gross Electricity Available', j)
        if whole and abs(sum(g.values()) + at('Import', j) - at('Export', j) - whole) <= 0.02 * whole:
            load[m] = whole * 1000
        else:
            print('    XK', m, 'load left out:', whole, 'against', round(sum(g.values()) + (at('Import', j) or 0) - (at('Export', j) or 0)))
    return result(gen, load, 'https://askdata.rks-gov.net/pxweb/en/ASKdata/ASKdata__Energy__Monthly%20indicators/tab01.px/')


# ---------- Switzerland: the energy office's own service, GWh per day ----------
def ch(old, full):
    """Generation up to yesterday (its last days are preliminary, and later ones are forecasts), consumption about a month later.
    A quarter at a time: the service mixes up the order of longer answers, so that pages of them overlap."""
    fuel = {'Flusskraft': 'hydro', 'Speicherkraft': 'hydro', 'Kernkraft': 'nuclear', 'Photovoltaik': 'solar', 'Thermische': 'other', 'Wind': 'wind'}
    zone, today, day, out = zoneinfo.ZoneInfo('Europe/Zurich'), dt.datetime.now(zoneinfo.ZoneInfo('Europe/Zurich')).date(), dt.timedelta(days=1), {}
    a = dt.date(2018, 1, 1)
    if old and not full:
        first = dt.date.fromisoformat(old['first'])
        a = today - 150 * day
        for i in range(min((a - first).days, len(old['load']))):
            out[first + i * day] = {**{f: v[i] for f, v in old['series'].items()}, 'load': old['load'][i]}
    ask = lambda what, x, y: fetch(f'https://energiedashboard.ch/api/v1/datasets/{what}/data?from={x}&to={y}&limit=1000')['data']
    while a < today:
        b = min(a + 90 * day, today - day)
        length = lambda d: (dt.datetime.combine(d + day, dt.time(), zone).timestamp() - dt.datetime.combine(d, dt.time(), zone).timestamp()) / 3600
        parts, use = {}, {}
        for r in ask('stromproduktion-swissgrid', a, b):
            parts.setdefault(dt.date.fromisoformat(r['datum'][:10]), {})[r['energietraeger']] = r['produktion_gwh']
        for r in ask('stromverbrauch-swissgrid-lv-und-endv', a, b):  # corrections are added below: the last one of a day counts
            use[dt.date.fromisoformat(r['datum'][:10])] = r['landesverbrauch_gwh']
        for i in range((b - a).days + 1):
            d, p, v = a + i * day, parts.get(a + i * day, {}), {}
            if set(p) - set(fuel):
                raise ValueError(f'CH: unknown {set(p) - set(fuel)}')
            if all(p.get(k) is not None for k in fuel):
                for k, f in fuel.items():
                    v[f] = v.get(f, 0) + p[k] * 1000 / length(d)
            if use.get(d):
                v['load'] = use[d] * 1000 / length(d)
            out[d] = {k: max(0, round(x, 1)) for k, x in v.items()}
        a = b + day
    days = sorted(out)
    while days and not out[days[-1]]:
        days.pop()
    return {'step': 'day', 'first': str(days[0]), 'unit': 'MW', 'series': {f: [out[d].get(f) for d in days] for f in sorted(set(fuel.values()))}, 'load': [out[d].get('load') for d in days],
            'load_is': 'national consumption, pumping included', 'source': 'https://energiedashboard.ch/strom/produktion'}


READERS = {**{c: eurostat(c) for c in EU}, 'NL': nl, 'XK': xk, 'CH': ch}

if __name__ == '__main__':
    for c in sys.argv[1:] or READERS:
        r = READERS[c](None, True)
        n = len(r['load'])
        print(c, r['first'], n, 'months', {f: round(v[-1] / 1000) if v[-1] is not None else None for f, v in r['series'].items()}, 'load', r['load'][-1] and round(r['load'][-1] / 1000),
              'gaps', sum(all(v[i] is None for v in r['series'].values()) for i in range(n)), sum(x is None for x in r['load']))
