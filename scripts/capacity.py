"""Installed capacity per country, from each country's official source, into public/data/capacity.json (MW).

    python -X utf8 scripts/capacity.py [--only US BR ...]

The first part reads the sources that give a file or an interface; a source that is down keeps its last figures. The second part (HAND) holds figures read
from reports that come out once a year or so, with the page they are from. A place with neither has no entry, and the map says "Data missing".
"names" replaces the usual fuel name where the source's own group is wider than one fuel. Lines for imports are left out everywhere. Needs openpyxl.
"""
import collections
import concurrent.futures as cf
import csv
import datetime as dt
import io
import json
import pathlib
import re
import sys
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / 'public/data/capacity.json'
UA = {'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}
CC = {'licence': 'CC BY 4.0', 'terms': 'https://creativecommons.org/licenses/by/4.0/'}
LO = {'licence': 'Licence Ouverte 2.0', 'terms': 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/'}
OGL = {'licence': 'Open Government Licence v3.0', 'terms': 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'}
MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']


def raw(url, body=None, head=None, t=90):
    return urllib.request.urlopen(urllib.request.Request(url, body, {**UA, **(head or {})}), timeout=t).read()


def get(url, body=None):
    return json.loads(raw(url, json.dumps(body).encode() if body is not None else None, {'Content-Type': 'application/json'} if body is not None else None).decode('utf-8-sig'))


def month(y, m):
    return f'{MONTHS[int(m) - 1]} {y}'


# ---------- Europe: Eurostat, once a year ----------
EU = 'AL AT BA BE BG CY CZ DK EE ES FI GE GR HR HU IE IT LT LU LV MD ME MK MT NL NO PL PT RO RS SE SI SK TR'.split()
SIEC = {'C0000': 'coal', 'P1000': 'peat', 'G3000': 'gas', 'O4000': 'oil', 'R5000_W6000': 'biomass', 'LF_G3000': 'gas_or_oil',
        'SF_LF': 'thermal', 'SF_LF_G3000': 'thermal', 'SF_G3000': 'thermal', 'RA200': 'geothermal', 'RA500': 'tidal', 'N9000': 'nuclear', 'X9900': 'other'}


def eurostat():
    d = get(f'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/nrg_inf_epc?operator=TOTAL&plant_tec=CAP_NET_ELC&unit=MW&sinceTimePeriod={dt.date.today().year - 4}')
    at = {k: d['dimension'][k]['category']['index'] for k in d['id']}

    def v(s, g, t):
        i = 0
        for k, n in zip(d['id'], d['size']):
            i = i * n + at[k][{'siec': s, 'geo': g, 'time': t}.get(k) or next(iter(at[k]))]
        return d['value'].get(str(i)) or 0
    out = {}
    for c in EU:
        g = 'EL' if c == 'GR' else c
        years = [t for t in sorted(at['time']) if g in at['geo'] and v('TOTAL', g, t)]
        if not years:
            continue
        y, mw = years[-1], collections.Counter()
        for s, f in SIEC.items():
            mw[f] += v(s, g, y)
        burned = sum(mw[f] for f in ('coal', 'peat', 'gas', 'oil', 'biomass', 'gas_or_oil', 'thermal'))
        mw['unsplit'] = max(0, v('CF', g, y) - burned)  # what the country reports for everything it burns, less what it gives by fuel
        pumped = v('RA130', g, y)
        mw['pumped_storage'], mw['hydro'] = pumped, v('RA100', g, y) - pumped
        on, off, wind = v('RA310', g, y), v('RA320', g, y), v('RA300', g, y)
        if c == 'MD':  # it has no sea, but its wind is entered as offshore
            on, off = on + off, 0
        if wind and abs(on + off - wind) < 2:
            mw['wind_onshore'], mw['wind_offshore'] = on, off
        else:
            mw['wind'] = wind  # not split, or a split that does not add up
        mw['solar'] = v('RA410', g, y) + v('RA420', g, y)
        assert abs(sum(mw.values()) - v('TOTAL', g, y)) < 60, (c, y, sum(mw.values()), v('TOTAL', g, y))
        out[c] = {'date': y, 'mw': {f: x for f, x in mw.items() if x >= 1}, 'names': {'biomass': 'Biomass and waste', 'coal': 'Coal', **({'unsplit': 'Oil shale, gas, biomass and waste'} if c == 'EE' else {})}}
    return out


# ---------- Germany: the Bundesnetzagentur's list of plants, a few times a year; small ones are in it as sums ----------
DE_FUEL = {'SolareStrahlungsenergie': 'solar', 'Wind (onshore)': 'wind_onshore', 'Wind (offshore)': 'wind_offshore', 'Erdgas': 'gas', 'Braunkohle': 'lignite', 'Steinkohle': 'coal', 'Biomasse': 'biomass',
           'Pumpspeicher': 'pumped_storage', 'Batteriespeicher': 'storage', 'Wasser': 'hydro', 'Mineraloelprodukte': 'oil', 'Abfall': 'waste', 'Geothermie': 'geothermal', 'Kernenergie': 'nuclear'}


def germany():
    base = 'https://www.bundesnetzagentur.de'
    page = raw(base + '/DE/Fachthemen/ElektrizitaetundGas/Versorgungssicherheit/Erzeugungskapazitaeten/Kraftwerksliste/start.html').decode('utf-8', 'replace')
    text = raw(base + re.search(r'href="([^"]*Kraftwerksliste_CSV\.csv[^"]*)"', page).group(1).replace('&amp;', '&')).decode('cp1252')
    _, m, y = re.search(r'Datenstand: (\d+)\.(\d+)\.(\d{4})', text).groups()
    mw = collections.Counter()
    for r in csv.DictReader(io.StringIO(text[text.index('EinheitMastrNummer;'):]), delimiter=';'):
        if not r['Kraftwerksstatus'].startswith('endg'):  # closed for good
            mw[DE_FUEL.get(r['Energietraeger'], 'other')] += float((r['Nettonennleistung_MW'] or '0').replace('.', '').replace(',', '.'))
    assert 250000 < sum(mw.values()) < 450000 and len(mw) > 12, dict(mw)
    return {'DE': {'date': month(y, m), 'mw': dict(mw), 'note': 'With reserve plants, and hydro plants in Austria, Luxembourg and Switzerland that feed the German grid'}}


# ---------- Norway and Sweden: the statistics offices, once a year, some months before Eurostat has them ----------
def ssb():
    d = get('https://data.ssb.no/api/pxwebapi/v2/tables/10431/data?lang=en&outputFormat=json-stat2&valueCodes[Krafttype]=*&valueCodes[ContentsCode]=Yting&valueCodes[Tid]=top(1)')
    at = {k: d['value'][i] for k, i in d['dimension']['Krafttype']['category']['index'].items()}
    return {'NO': {'date': next(iter(d['dimension']['Tid']['category']['index'])), 'mw': {'hydro': at['01'], 'wind_onshore': at['03'], 'solar': at['04'], 'thermal': at['02']},
                   'names': {'hydro': 'Hydro and pumped storage', 'thermal': 'Gas, biomass, waste or oil'}, 'check': at['00']}}


def scb():
    url = 'https://api.scb.se/OV0104/v1/doris/en/ssd/EN/EN0105/EN0105A/AnlInstEffBrProd'
    y = next(v for v in get(url)['variables'] if v['code'] == 'Tid')['values'][-1]
    pick = {'Elomrade': '00', 'ContentsCode': '000006HP', 'Tid': y}
    d = get(url, {'query': [{'code': k, 'selection': {'filter': 'item', 'values': [v]}} for k, v in pick.items()], 'response': {'format': 'json'}})['data']
    at = {r['key'][1]: r['values'][0] for r in d}
    return {'SE': {'date': y, 'mw': {f: float(at[k]) for k, f in {'Vattenkraft': 'hydro', 'Vind': 'wind', 'sol': 'solar', 'Karnkraft': 'nuclear', 'Konv': 'thermal'}.items()},
                   'names': {'hydro': 'Hydro and pumped storage', 'thermal': 'Biomass, waste, oil or gas'}}}


# ---------- Denmark: Energinet, every month ----------
def energinet():
    r = get('https://api.energidataservice.dk/dataset/CapacityPerMunicipality?limit=120&sort=Month%20desc')['records']
    m = r[0]['Month'][:7]
    r = [x for x in r if x['Month'][:7] == m]
    assert len(r) > 95, len(r)
    add = lambda k: sum(x[k] or 0 for x in r)
    return {'DK': {'date': month(m[:4], m[5:]), 'names': {'thermal': 'Biomass, waste, gas, coal or oil'},
                   'mw': {'solar': add('SolarPowerCapacity'), 'wind_onshore': add('OnshoreWindCapacity'), 'wind_offshore': add('OffshoreWindCapacity'), 'thermal': add('CapacityGe100MW') + add('CapacityLt100MW')}}}


# ---------- Poland: the Ministry of Energy's monthly figures, which the state's Energy Market Agency puts out ----------
def poland():  # one figure for all wind, at sea too
    import openpyxl
    page = raw('https://www.are.waw.pl/badania-statystyczne/wynikowe-informacje-statystyczne').decode('utf-8', 'replace')
    files = {(yy, mm): f for f, mm, yy in re.findall(r'(/uploads/ISOEE_(0[1-9]|1[0-2])(\d\d)_[A-Za-z0-9_]+\.xlsx)', page)}
    (yy, mm), link = max(files.items())
    book = openpyxl.load_workbook(io.BytesIO(raw('https://www.are.waw.pl' + link)), read_only=True, data_only=True)
    rows = next(r for r in ([list(r) for r in s.iter_rows(values_only=True)] for s in book) if 'Moc elektryczna zainstalowana' in str(r[0][0]))
    assert str(rows[3][4]) == f'20{yy}', rows[3]
    at = {int(r[2]): float(r[4]) for r in rows if len(r) > 4 and re.fullmatch(r'\d\d', str(r[2]))}  # the table numbers its lines
    names = {int(r[2]): str(r[1]).strip() for r in rows if len(r) > 4 and re.fullmatch(r'\d\d', str(r[2]))}
    for n, w in {3: 'kamienny', 5: 'brunatny', 6: 'gaz', 9: 'szczytowo', 21: 'kamienny', 22: 'gaz', 25: 'RAZEM', 26: 'cieplne', 28: 'wodne', 29: 'wiatrowe', 30: 'biogaz', 31: 'biomas', 32: 'fotowoltaika', 33: 'hybrydowa', 34: 'inne'}.items():
        assert w in names[n], (n, names[n])
    mw = {'coal': at[3] + at[21], 'lignite': at[5], 'gas': at[6] + at[22], 'pumped_storage': at[9], 'hydro': at[28], 'wind': at[29], 'biomass': at[30] + at[31], 'solar': at[32]}
    mw['other'] = at[26] - mw['coal'] - mw['lignite'] - mw['gas'] + at[33] + at[34]
    return {'PL': {'date': month('20' + yy, mm), 'mw': mw, 'check': at[25]}}


# ---------- Finland: the Energy Authority's register of plants from 1 MVA up, and its count of the solar below that ----------
FI_FUEL = [('peat', 'peat'), ('hard coal', 'coal'), ('natural gas', 'gas'), ('distillate', 'oil'), ('nuclear', 'nuclear'), ('liquors|wood|biogas|waste', 'biomass')]
FI_SMALL = (1251, '2025')  # MW of solar under 1 MW, energiavirasto.fi, 11 June 2026


def finland():
    import openpyxl
    page = raw('https://energiavirasto.fi/toimitusvarmuus').decode('utf-8', 'replace')
    link = re.search(r'href="(/documents/[^"]*voimalaitosrekisteri[^"]*)"', page).group(1)
    rows = list(openpyxl.load_workbook(io.BytesIO(raw('https://energiavirasto.fi' + link)), read_only=True, data_only=True)['English'].iter_rows(values_only=True))
    d, m, y = re.search(r'(\d+)\.(\d+)\.(\d{4})', ' '.join(str(c) for c in rows[0] if c)).groups()
    kind, size, fuel = (rows[1].index(k) for k in ('Type', 'Maximum, total, MW', 'Main fuel'))
    mw = collections.Counter({'solar': FI_SMALL[0]})
    for r in rows[2:]:
        if r[0] and r[size]:
            f = {'Wind power': 'wind', 'Hydro power': 'hydro', 'Solar': 'solar', 'Nuclear energy': 'nuclear'}.get(r[kind]) or next((f for w, f in FI_FUEL if re.search(w, str(r[fuel]).lower())), 'other')
            mw[f] += float(str(r[size]).replace(',', '.'))
    return {'FI': {'date': month(y, m), 'mw': dict(mw), 'names': {'biomass': 'Biomass and waste', 'coal': 'Coal'}, 'note': f'By main fuel. Solar under 1 MW as of {FI_SMALL[1]}'}}


# ---------- France and its islands: the register of plants, every month or two ----------
ISLES = {'GP': 'Guadeloupe', 'GF': 'Guyane', 'COR': 'Corse'}  # Réunion's thermal plants stand in the register more than once (Le Port, Saint-Louis, Sainte-Marie), so it has no figure
FIL = {'Bioénergies': 'biomass', 'Eolien': 'wind', 'Hydraulique': 'hydro', 'Solaire': 'solar', 'Stockage non hydraulique': 'storage', 'Thermique non renouvelable': 'oil', 'Géothermie': 'geothermal'}


REG = 'https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/registre-national-installation-production-stockage-electricite-agrege'


def odre():
    title = get(REG)['metas']['default']['title']
    when = re.search(r'au \d+/(\d+)/(\d{4})', title)
    when = month(when.group(2), when.group(1))
    ask = lambda by, where: get(f"{REG}/records?{urllib.parse.urlencode({'select': f'{by},sum(puismaxinstallee) as kw', 'where': where, 'group_by': by, 'limit': 100})}")['results']
    out = {}
    for c, name in ISLES.items():
        mw = collections.Counter()
        for r in ask('filiere,gestionnaire', f'region="{name}"'):
            if r['gestionnaire'] != 'RTE':  # plants in mainland France that are filed under an island by mistake
                mw[FIL[r['filiere']]] += r['kw'] / 1000
        out[c] = {'date': when, 'mw': dict(mw), 'names': {'biomass': 'Biomass and waste'}}
    main = 'region is not null and not (region in ("Corse","Guadeloupe","Guyane","La Réunion","Martinique","Mayotte"))'
    burn, mw = {'Charbon': 'coal', 'Gaz': 'gas', 'Fioul': 'oil'}, collections.Counter()
    for r in ask('filiere,combustible,technologie,regime', main):
        if r['regime'] == 'En retrait provisoire':  # coal plants that closed years ago are still listed
            continue
        f = {**FIL, 'Nucléaire': 'nuclear', 'Energies Marines': 'tidal'}.get(r['filiere'], 'other')
        if r['filiere'] == 'Thermique non renouvelable':
            f = burn.get(r['combustible'], 'other')
        elif r['technologie'] == 'Pompage turbinage':
            f = 'pumped_storage'
        mw[f] += r['kw'] / 1000
    assert 150000 < sum(mw.values()) < 260000 and min(mw['nuclear'], mw['gas'], mw['wind']) > 9000, dict(mw)
    out['FR'] = {'date': when, 'mw': dict(mw), 'names': {'biomass': 'Biomass and waste'}}
    return out


# ---------- United Kingdom: DESNZ, renewables every quarter and the rest once a year ----------
def uk():
    import openpyxl
    page = lambda s: json.dumps(get(f'https://www.gov.uk/api/content/government/statistics/{s}'))
    link = lambda t, n: re.search(rf'https://assets\.publishing\.service\.gov\.uk/[^"\\]*/{n}[^"\\/]*\.xlsx', t, re.I).group(0)
    a = openpyxl.load_workbook(io.BytesIO(raw(link(page('electricity-chapter-5-digest-of-united-kingdom-energy-statistics-dukes'), r'DUKES_5\.7'))), data_only=True)['5.7']
    b = openpyxl.load_workbook(io.BytesIO(raw(link(page('energy-trends-section-6-renewables'), r'ET_6\.1'))), data_only=True)['Quarter']
    rows = [[c for c in r if c is not None] for r in a.iter_rows(values_only=True)]
    y = next(str(r[-1]).strip() for r in rows if r and str(r[0]).startswith('Generator Type'))
    big = {str(r[1]).strip(): r[-1] for r in rows if len(r) > 3 and r[0] == 'All generating companies'}
    ren, col, ry, rq = {}, None, 0, 0
    for r in b.iter_rows(values_only=True):
        if str(r[0]).startswith('CUMULATIVE INSTALLED CAPACITY'):
            col = max(i for i, c in enumerate(r) if re.match(r'\d{4}\s+\d', str(c)))
            ry, rq = re.match(r'(\d{4})\s+(\d)', str(r[col])).groups()
        elif col and r[0]:
            ren[re.sub(r'\[.*', '', str(r[0])).strip()] = r[col]
            if r[0] == 'TOTAL':
                break
    bio = ['Landfill gas', 'Sewage sludge digestion', 'Energy from waste', 'Animal Biomass (non-AD)', 'Anaerobic digestion', 'Plant biomass', 'Liquid biofuels']
    mw = {'coal': big['Coal fired'], 'oil': big['Oil fired'], 'gas': big['Gas fired'], 'nuclear': big['Nuclear stations'], 'pumped_storage': big['Pumped hydro'], 'other': big['Other fossil fuels'],
          'wind_onshore': ren['Onshore wind'], 'wind_offshore': ren['Offshore wind - seabed'] + ren['Offshore wind - floating'], 'tidal': ren['Shoreline wave / tidal'], 'solar': ren['Solar photovoltaics'],
          'hydro': ren['Small scale hydro'] + ren['Large scale hydro'], 'biomass': sum(ren[k] for k in bio)}
    return {'GB': {'date': month(ry, int(rq) * 3), 'mw': mw, 'names': {'biomass': 'Biomass and waste', 'tidal': 'Wave and tidal'}, 'note': f'Gas, oil, coal, nuclear and pumped storage as of {y}. Batteries not included'}}


# ---------- United States and Puerto Rico: EIA, every month ----------
EIA = {'NG': 'gas', 'NUC': 'nuclear', 'SUN': 'solar', 'WND': 'wind_onshore', 'WAT': 'hydro', 'GEO': 'geothermal', 'MWH': 'storage', 'MSW': 'waste', **{k: 'coal' for k in 'SUB BIT RC WC SGC LIG ANT'.split()},
       **{k: 'oil' for k in 'DFO RFO KER JF WO PC SGP'.split()}, **{k: 'biomass' for k in 'BLQ WDS WDL AB OBG OBL OBS LFG SLW'.split()}}
REGION = {'CAL': 'BANC CISO IID LDWP TIDC', 'CAR': 'CPLE CPLW DUK SC SCEG YAD', 'CENT': 'SPA SWPP', 'FLA': 'FMPP FPC FPL GVL HST JEA NSB SEC TAL TEC', 'MIDA': 'PJM', 'MIDW': 'AECI EEI GLHB LGEE MISO', 'NE': 'ISNE', 'NY': 'NYIS',
          'NW': 'AVA AVRN BPAT CHPD DOPD GCPD GRID GWA IPCO NEVP NWMT PACE PACW PGE PSCO PSEI SCL TPWR WACM WAUW WWA', 'SE': 'AEC SEPA SOCO', 'SW': 'AZPS DEAA EPE GRIF GRMA HGMA PNM SRP TEPC WALC', 'TEN': 'TVA', 'TEX': 'ERCO'}
BA = {b: f'US-{r}' for r, x in REGION.items() for b in x.split()}  # the grid areas of each region, as in EIA's own grid monitor


def eia():
    import openpyxl
    page = raw('https://www.eia.gov/electricity/data/eia860m/').decode('utf-8', 'replace')
    for path, m, y in re.findall(r'href="([^"]*/(\w+?)_generator(\d{4})\.xlsx)"', page)[:3]:  # the page can name a month before its file is there
        file = raw(urllib.parse.urljoin('https://www.eia.gov', path))
        if file[:2] == b'PK':
            break
    book = openpyxl.load_workbook(io.BytesIO(file), read_only=True, data_only=True)
    out = collections.defaultdict(collections.Counter)
    for sheet in ('Operating', 'Operating_PR'):
        head = None
        for r in book[sheet].iter_rows(values_only=True):
            if r[0] == 'Entity ID':
                head = {k: i for i, k in enumerate(r)}
            elif head and isinstance(r[head['Net Summer Capacity (MW)']], (int, float)):
                code, mover, mw = r[head['Energy Source Code']], r[head['Prime Mover Code']], r[head['Net Summer Capacity (MW)']]
                f = 'pumped_storage' if mover == 'PS' else 'wind_offshore' if mover == 'WS' else EIA.get(code, 'other')
                if sheet == 'Operating_PR':
                    out['PR'][f] += mw
                else:
                    out['US'][f] += mw
                    if r[head['Balancing Authority Code']] in BA:
                        out[BA[r[head['Balancing Authority Code']]]][f] += mw
    return {k: {'date': f'{m.title()} {y}', 'mw': dict(v), 'names': {'coal': 'Coal'}} for k, v in out.items()}


# ---------- Canada: Statistics Canada, once a year ----------
def canada():
    api = 'https://www150.statcan.gc.ca/t1/wds/rest/'
    where = dict(zip(range(1, 15), ['CA', 'CA-NL', 'CA-PE', 'CA-NS', 'CA-NB', 'CA-QC', 'CA-ON', 'CA-MB', 'CA-SK', 'CA-AB', 'CA-BC', 'CA-YT', 'CA-NT', 'CA-NU']))
    kind = {1: 'total', 2: 'hydro', 3: 'wind', 4: 'tidal', 5: 'solar', 12: 'geothermal', 11: 'other', 8: 'nuclear', 7: 'thermal', 9: 'thermal', 10: 'thermal'}
    ask = [{'productId': 25100022, 'coordinate': f'{g}.1.{k}.0.0.0.0.0.0.0', 'latestN': 1} for g in where for k in kind]
    got = collections.defaultdict(dict)
    for r in get(api + 'getDataFromCubePidCoordAndLatestNPeriods', ask):
        o = r['object']
        if r['status'] == 'SUCCESS' and o['vectorDataPoint']:
            g, _, k = o['coordinate'].split('.')[:3]
            p = o['vectorDataPoint'][0]
            got[where[int(g)]][int(k)] = (p['refPer'][:4], float(p['value'] or 0) / 1000)
    out = {}
    for c, v in got.items():
        y, total = v[1]
        mw = collections.Counter()
        for k, f in kind.items():
            if k != 1 and k in v and v[k][0] == y:
                mw[f] += v[k][1]
        if c == 'CA' or total - sum(mw.values()) > 1:
            print(c, y, 'total', round(total), 'sum', round(sum(mw.values())))
        mw['other'] += max(0, total - sum(mw.values()))
        out[c] = {'date': y, 'mw': dict(mw), 'names': {'thermal': 'Gas, coal, oil and biomass'}}
    return out


# ---------- Brazil: ONS, every month ----------
BR = {'EÓLICA': 'wind', 'FOTOVOLTAICA': 'solar', 'HIDRÁULICA': 'hydro', 'NUCLEAR': 'nuclear', 'BIOMASSA': 'biomass', 'CARVÃO': 'coal', 'GÁS': 'gas', 'RESÍDUO CICLO COMBINADO': 'gas', 'MULTI-COMBUSTÍVEL GÁS/DIESEL': 'gas_or_oil',
      'MULTI-COMBUSTÍVEL DIESEL/ÓLEO': 'oil', 'ÓLEO COMBUSTÍVEL': 'oil', 'ÓLEO DIESEL': 'oil'}


def brazil():
    text = raw('https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/capacidade-geracao/CAPACIDADE_GERACAO.csv').decode('utf-8-sig')
    out = collections.defaultdict(collections.Counter)
    for r in csv.DictReader(io.StringIO(text), delimiter=';'):
        if r['dat_desativacao'].strip() or r['id_subsistema'].strip() == 'PY':  # closed, or Paraguay's half of Itaipu
            continue
        f = 'solar' if r['nom_tipousina'].strip() == 'FOTOVOLTAICA' else BR.get(r['nom_combustivel'].strip(), 'other')
        for k in ('BR', f"BR-{r['id_subsistema'].strip()}"):
            out[k][f] += float(r['val_potenciaefetiva'] or 0)
    today = dt.date.today()
    return {k: {'date': month(today.year, today.month), 'mw': dict(v), 'names': {'coal': 'Coal'}, 'note': 'Plants run by the grid operator only'} for k, v in out.items()}


def uruguay():
    pkg = get('https://catalogodatos.gub.uy/api/3/action/package_show?id=miem-potencia-instalada-por-fuente')['result']
    url = next(r['url'] for r in pkg['resources'] if r['format'].upper() == 'CSV')
    rows = [r for r in csv.DictReader(io.StringIO(raw(url).decode('latin-1')), delimiter=';') if r['TOTAL']]
    last = rows[-1]
    v = lambda k: float(last[k] or 0)
    return {'UY': {'date': next(iter(last.values())), 'mw': {'gas_or_oil': v('TOTAL_F'), 'biomass': v('TOTAL_B'), 'hydro': v('TOTAL_H'), 'wind': v('TOTAL_Eo'), 'solar': v('TOTAL_S')}, 'names': {'gas_or_oil': 'Oil and gas'}, 'check': v('TOTAL')}}


NZF = {'Hydro': 'hydro', 'Gas': 'gas', 'Wind': 'wind', 'Geothermal': 'geothermal', 'Solar': 'solar', 'Coal/Gas': 'coal_or_gas', 'Coal': 'coal', 'Diesel': 'oil', 'Electrical Energy': 'storage', 'Wood': 'biomass', 'Biogas': 'biomass'}


def zealand():
    today, mw = dt.date.today().isoformat(), collections.Counter()
    for r in csv.DictReader(io.StringIO(raw('https://www.emi.ea.govt.nz/Wholesale/Datasets/Generation/GenerationFleet/Existing/DispatchedGenerationPlant.csv').decode('utf-8-sig'))):
        if r['EffectiveStartDate'] <= today <= r['EffectiveEndDate'] and not (r['DateDecommissioned'] and r['DateDecommissioned'] <= today):
            mw[NZF.get(r['Fuel'].strip().title(), 'other')] += float(r['NameplateMegawatts'] or 0)
    return {'NZ': {'date': month(today[:4], today[5:7]), 'mw': dict(mw), 'note': 'Plants run by the grid operator only'}}


def taiwan():
    """The capacity of each unit stands beside its output, in the file the live figures come from."""
    d = get('https://service.taipower.com.tw/data/opendata/apply/file/d006001/001.json')
    mw = collections.Counter()
    kinds = [('核能', 'nuclear'), ('燃氣', 'gas'), ('燃煤', 'coal'), ('汽電共生', 'thermal'), ('燃料油', 'oil'), ('輕油', 'oil'), ('太陽能', 'solar'), ('風力', 'wind'), ('水力', 'hydro')]
    for r in d['aaData']:
        kind, name, cap = list(r.values())[:3]
        if '小計' in name or '負載' in kind:  # subtotals, and storage a second time while it charges
            continue
        v = re.match(r'[\d,.]+', str(cap).strip())
        if not v:
            continue
        f = ('storage' if '電池' in name else 'pumped_storage') if '儲能' in kind else ('geothermal' if '地熱' in name else 'biomass' if '生質' in name else 'other') if '其它再生' in kind else next((k for w, k in kinds if w in kind), 'other')
        mw[f] += float(v.group(0).replace(',', ''))
    assert 50000 < sum(mw.values()) < 90000, dict(mw)
    return {'TW': {'date': month(d['DateTime'][:4], d['DateTime'][5:7]), 'mw': dict(mw), 'names': {'coal': 'Coal', 'thermal': 'Cogeneration'}}}


READ = {  # in this order: a later source replaces an earlier one unless its figures are older
    'ssb': (ssb, {'name': 'Statistics Norway', 'url': 'https://www.ssb.no/en/statbank/table/10431', **CC}),
    'scb': (scb, {'name': 'Statistics Sweden', 'url': 'https://www.statistikdatabasen.scb.se/pxweb/en/ssd/START__EN__EN0105__EN0105A/AnlInstEffBrProd/', 'licence': 'CC0', 'terms': 'https://creativecommons.org/publicdomain/zero/1.0/'}),
    'eurostat': (eurostat, {'name': 'Eurostat', 'url': 'https://ec.europa.eu/eurostat/databrowser/view/nrg_inf_epc', **CC}),
    'bnetza': (germany, {'name': 'Bundesnetzagentur', 'url': 'https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/Versorgungssicherheit/Erzeugungskapazitaeten/Kraftwerksliste/start.html',
                         'licence': 'dl-de/by-2.0', 'terms': 'https://www.govdata.de/dl-de/by-2-0'}),
    'energinet': (energinet, {'name': 'Energinet', 'url': 'https://www.energidataservice.dk/tso-electricity/CapacityPerMunicipality', **CC}),
    'are': (poland, {'name': 'Ministry of Energy / ARE', 'url': 'https://www.are.waw.pl/badania-statystyczne/wynikowe-informacje-statystyczne', 'licence': 'Reuse with credit'}),
    'energiavirasto': (finland, {'name': 'Finnish Energy Authority', 'url': 'https://energiavirasto.fi/toimitusvarmuus', 'licence': 'No licence stated'}),
    'odre': (odre, {'name': 'RTE / ODRÉ', 'url': 'https://odre.opendatasoft.com/explore/dataset/registre-national-installation-production-stockage-electricite-agrege/', **LO}),
    'desnz': (uk, {'name': 'UK Department for Energy Security and Net Zero', 'url': 'https://www.gov.uk/government/statistics/electricity-chapter-5-digest-of-united-kingdom-energy-statistics-dukes', **OGL}),
    'eia': (eia, {'name': 'U.S. EIA', 'url': 'https://www.eia.gov/electricity/data/eia860m/', 'licence': 'Public domain'}),
    'statcan': (canada, {'name': 'Statistics Canada', 'url': 'https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2510002201', 'licence': 'Statistics Canada Open Licence', 'terms': 'https://www.statcan.gc.ca/en/reference/licence'}),
    'ons': (brazil, {'name': 'ONS', 'url': 'https://dados.ons.org.br/dataset/capacidade-geracao', 'licence': 'CC BY', 'terms': CC['terms']}),
    'miem': (uruguay, {'name': 'MIEM', 'url': 'https://catalogodatos.gub.uy/dataset/miem-potencia-instalada-por-fuente', 'licence': 'Open data licence of Uruguay'}),
    'emi': (zealand, {'name': 'Electricity Authority', 'url': 'https://www.emi.ea.govt.nz/Wholesale/Datasets/Generation/GenerationFleet/Existing', **CC}),
    'taipower': (taiwan, {'name': 'Taiwan Power Company', 'url': 'https://data.gov.tw/dataset/8931', 'licence': 'Open Government Data License', 'terms': 'https://data.gov.tw/license'}),
}

NONE, ARR = 'No licence stated', 'All rights reserved'
# Place: (date, source name, page, licence, {fuel: MW}, {names}, note). All read 28 and 29 December 2026.
HAND = {
    'LT': ('June 2026', 'Litgrid', 'https://www.litgrid.eu/en/power-system/electric-power-system/installed-capacity', ARR,
           {'gas': 1333, 'thermal': 160, 'waste': 55, 'other': 35, 'pumped_storage': 900, 'storage': 478 + 212, 'wind_onshore': 2679, 'solar': 3537, 'hydro': 130, 'biomass': 204 + 16}, {'thermal': 'Mixed fuels'}, ''),
    'LV': ('2025', 'Central Statistical Bureau', 'https://data.stat.gov.lv/pxweb/en/OSP_PUB/START__ENT__EN__ENA/ENA040/', 'CC BY 4.0',
           {'hydro': 1588, 'solar': 1242, 'gas': 1029.6, 'wind_onshore': 130, 'biomass': 83 + 36, 'oil': 0.6}, {}, 'Batteries not included'),
    'EE': ('2026', 'Elering', 'https://eleringweb.cdn.prismic.io/eleringweb/qGH7SZpIvPJd0HY1_Elering-Eesti-elektrivarustuskindluse-aruanne-2026.pdf', ARR,
           {'oil_shale': 1249 + 10 + 77 + 1.4, 'solar': 1511, 'wind_onshore': 699, 'storage': 364, 'other': 250, 'biomass': 142.8 + 4.1 + 2.4, 'waste': 17, 'gas': 13.5, 'hydro': 8.4}, {'other': 'Kiisa reserve plant'}, ''),
    'HU': ('December 2026', 'MAVIR', 'https://www.mavir.hu/web/mavir/energia-mix-eromuvi-beepitett-teljesitokepesseg-adatok', ARR,
           {'solar': 5048.6 + 899.6 + 3062.2, 'gas': 3106.1, 'nuclear': 2026.6, 'storage': 1147.1, 'coal': 684.0, 'biomass': 475.4, 'oil': 438.3, 'wind_onshore': 325.1, 'hydro': 62.4, 'waste': 34.8, 'geothermal': 2.7, 'other': 2.3},
           {'coal': 'Coal and lignite'}, ''),
    'TW': ('December 2026', 'Taiwan Power Company', 'https://data.gov.tw/dataset/8931', 'Open Government Data License', {'total': 61510}, {}, ''),
    'TN': ('2021', 'INS', 'https://www.ins.tn/statistiques/147', 'Open data, commercial use allowed', {'gas_or_oil': 660 + 2083 + 2879, 'hydro': 62, 'wind': 240}, {'gas_or_oil': 'Gas and oil'}, 'Solar not included'),
    'JP': ('March 2026', 'OCCTO', 'https://www.occto.or.jp/en/assets/information_disclosure/supply_plan/files/2026_Aggregation_of_Electricity_Supply_Plan_260805.pdf', ARR,
           {'coal': 51380, 'gas': 78450, 'oil': 12200, 'nuclear': 33080, 'hydro': 22140, 'pumped_storage': 27340, 'wind': 6840, 'solar': 80190, 'geothermal': 510, 'biomass': 7180, 'waste': 1350, 'storage': 660, 'other': 2310}, {'coal': 'Coal', 'oil': 'Oil and other'}, ''),
    'CN': ('November 2026', 'National Energy Administration', 'https://www.nea.gov.cn/20261224/824aa8efe2e04c9c827b4e6d833a9574/c.html', NONE,  # the table is a picture on the page
           {'thermal': 1608290, 'solar': 1344040, 'wind': 722930, 'hydro': 459360, 'nuclear': 68560, 'other': 4203220 - 4203180}, {'thermal': 'Coal, gas, oil and biomass', 'hydro': 'Hydro and pumped storage'}, ''),
    'IN': ('November 2026', 'Central Electricity Authority', 'https://cea.nic.in/installed-capacity-report/?lang=en', NONE,
           {'coal': 225068, 'lignite': 6370, 'gas': 19144, 'oil': 288, 'hydro': 52315 + 5189, 'wind': 59769, 'solar': 180537, 'biomass': 10869, 'waste': 1018, 'nuclear': 8780}, {'hydro': 'Hydro and pumped storage'}, ''),
    'BD': ('November 2026', 'Bangladesh Power Development Board', 'https://bpdb.gov.bd/pages/static-pages/6922db6e933eb65569e0a1bc', NONE, {'total': 29088 - 2696}, {}, ''),
    'LK': ('March 2026', 'PUCSL', 'https://www.pucsl.gov.lk/wp-content/uploads/2026/08/Renewable-Generation-Report-2026-1st-Quarter.pdf', NONE,
           {'solar': 2052 + 367 + 307, 'hydro': 1530 + 437, 'oil': 1150, 'coal': 810, 'wind': 163 + 104, 'biomass': 54, 'waste': 10}, {'coal': 'Coal'}, ''),
    'BT': ('September 2026', 'Bhutan Power System Operator', 'https://bpso.bt/reports/report_download/607', ARR, {'hydro': 18 + 32 + 54 + 60 + 64 + 126 + 118 + 336 + 720 + 1020 + 1020, 'solar': 22.38}, {}, 'Very small plants not included'),
    'PK': ('June 2025', 'NEPRA', 'https://nepra.org.pk/publications/State%20of%20Industry%20Reports/State%20of%20Industry%20Report%202025.pdf', 'For information and research only',
           {'thermal': 20544 + 2396 + 104 + 90, 'hydro': 11500, 'nuclear': 3620, 'wind': 1838, 'solar': 680 + 100, 'biomass': 249}, {'thermal': 'Gas, coal and oil'}, 'Rooftop solar not included'),
    'KZ': ('January 2026', 'KEGOC', 'https://ar2025.kegoc.kz/en/industry-structure.html', ARR, {'coal': 13679.0, 'gas_or_oil': 4074.5 + 2772.4, 'wind': 2071.0, 'solar': 1353.0, 'hydro': 2856.0, 'biomass': 1.1}, {'coal': 'Coal', 'gas_or_oil': 'Gas and oil'}, ''),
    'TJ': ('December 2026', 'Ministry of Energy and Water Resources', 'https://mewr.tj/?lang=tj&p=9413', ARR, {'total': 7083}, {}, ''),
    'MN': ('2025', 'Energy Regulatory Commission', 'https://online.fliphtml5.com/seigx/ERC-statistic---2025-eng/#p=19', NONE, {'thermal': 1591, 'renewable': 336.8, 'oil': 8.6}, {'thermal': 'Combined heat and power', 'renewable': 'Renewables'}, ''),
    'MO': ('2026', 'CEM', 'https://www.cem-macau.com/en/about-cem/company-profile/operation/', ARR, {'oil': 271.4, 'gas': 136.4}, {}, "CEM's own plants only"),
    'TH': ('2025', 'EPPO', 'https://www.eppo.go.th/?p=27591', NONE, {'total': 49962.11 - 6234.90}, {}, ''),
    'VN': ('2026', 'EVN', 'https://en.evn.com.vn/d/en-US/news/EVN-ensures-power-supply-achieves-and-surpasses-multiple-2026-plan-targets-60-163-501856', 'Reuse with credit', {'total': 90545}, {}, ''),
    'BN': ('2025', 'Department of Economic Planning and Statistics', 'https://www.deps.gov.bn/wp-content/uploads/2026/07/BDSYB_2025.pdf', NONE, {'total': 1050.25}, {}, ''),
    'PA': ('June 2026', 'ASEP', 'https://asep.gob.pa/wp-content/uploads/electricidad/estadisticas_mensuales/2026/JUNIO_2026.pdf', 'Reuse with credit',
           {'hydro': 620.0 + 1227.57, 'gas': 1051, 'coal': 300, 'oil': 580.64 + 234.33, 'wind': 336, 'solar': 770.65}, {'coal': 'Coal'}, ''),
    'EC': ('September 2026', 'ARCONEL', 'https://arconel.gob.ec/balance-nacional-de-energia-electrica/', NONE,
           {'hydro': 5373.858, 'wind': 71.15, 'solar': 29.128, 'biomass': 156.05 + 11.12, 'gas_or_oil': 3789.687}, {'gas_or_oil': 'Oil and gas'}, ''),
    'BO': ('November 2026', 'CNDC', 'https://www.cndc.bo/wp-json/cndc/v1/dashboard/potencia', ARR, {'gas_or_oil': 2387.51, 'hydro': 715.81, 'biomass': 177.09, 'solar': 167.58, 'wind': 135}, {'gas_or_oil': 'Gas and oil'}, 'Plants on the national grid only'),
    'CR': ('October 2026', 'ICE', 'https://apps.grupoice.com/CenceWeb/documentos/3/3007/273/Informe%20Mensual%20Octubre%202026.pdf', ARR,
           {'hydro': 1750.690 + 427.931 + 56.794 + 111.850, 'thermal': 495.962, 'wind': 91.800 + 163.830 + 154.985, 'geothermal': 262.660, 'solar': 11.300 + 16.287 + 65.789}, {'thermal': 'Fossil fuels'}, 'Rooftop solar not included'),
    'DO': ('May 2026', 'Ministry of Energy and Mines', 'https://mem.gob.do/wp-content/uploads/2026/07/05.-Boletin-Informativo-Generacion-y-Gestion-Energia-Mayo-2026.pdf', ARR,
           {'gas': 2268, 'solar': 1717, 'oil': 1195 + 100, 'coal': 1064, 'hydro': 623, 'wind': 483, 'biomass': 30}, {'coal': 'Coal'}, ''),
    'NI': ('December 2024', 'Ministry of Energy and Mines', 'https://www.mem.gob.ni/wp-content/uploads/2026/02/Anuario-Estadistico-Electrico-2024.pdf', ARR,
           {'oil': 884.23, 'biomass': 218.20, 'wind': 186.20, 'geothermal': 165.44, 'hydro': 158.31, 'solar': 37.28}, {}, ''),
    'GT': ('September 2026', 'AMM', 'https://www.amm.org.gt/pdfs2/programas_despacho/03_PROGRAMAS_DE_LARGO_PLAZO/2026-2027/04_PLP20260101_REP_VD.pdf', NONE,  # tables 7 to 18, plant by plant: table 6's 3,967.31 plus the 146.271 of table 19 that was out of service
           {'hydro': 1371.48 + 48.355 + 99.403, 'solar': 487 + 219.626, 'coal': 594.542, 'biomass': 560.444 + 9.48, 'oil': 451.261 + 104.573, 'wind': 109.8, 'geothermal': 32.675, 'gas': 12.921 + 9.435 + 2.586}, {'coal': 'Coal and petroleum coke'}, 'Effective capacity. Most of biomass is sugar mills, which can also burn oil or coal'),
    'MX': ('December 2024', 'SENER', 'https://sidof.segob.gob.mx/notas/docFuente/5770297', NONE,
           {'gas_or_oil': 35669 + 11300 + 3953 + 717 + 2293, 'coal': 5463, 'nuclear': 1608, 'hydro': 12612, 'geothermal': 976, 'wind': 7512, 'solar': 7961 + 92, 'biomass': 387}, {'coal': 'Coal', 'gas_or_oil': 'Gas and oil'}, 'Rooftop solar not included'),
    'NG': ('March 2026', 'NERC', 'https://nerc.gov.ng/wp-content/uploads/2026/07/2026_Q1-Report.pdf', ARR, {'hydro': 578 + 760 + 600 + 700 + 40, 'gas': 13625 - 2678}, {}, 'Plants on the grid only'),
    'KE': ('June 2026', 'Kenya Power', 'https://kplc.co.ke/storage/01M8DMWZ4EK73C4460WQZCNJA7.pdf', NONE,  # its 3,309 counts 200 MW of imports from Ethiopia too
           {'hydro': 826 + 13.4, 'oil': 173 + 393 + 43, 'geothermal': 755 + 255, 'wind': 25.5 + 310 + 100 + 0.5, 'solar': 160.3 + 50 + 2.7, 'biomass': 2.0}, {}, "Companies' own plants not included"),
    'EG': ('June 2025', 'EEHC', 'https://www.eehc.gov.eg/CMSEehc/media/iamhab4c/التقرير-النسخة-العربي-صور_opt.pdf', NONE, {'gas_or_oil': 2843.81 + 17603.5 + 32281.87, 'hydro': 2831.68, 'solar': 2374, 'wind': 2884.32}, {'gas_or_oil': 'Gas and oil'}, ''),
    'GH': ('2025', 'Energy Commission', 'https://www.energycom.gov.gh/index.php/planning/energy-statistics', NONE, {'gas_or_oil': 4073, 'hydro': 1584, 'renewable': 183}, {'gas_or_oil': 'Gas and oil', 'renewable': 'Other renewables'}, ''),
    'SN': ('2025', 'Senelec', 'https://www.senelec.sn/media/rapports/pdf/Rapport_annuel_Senelec_2025_VF.pdf', ARR, {'thermal': 1711.14, 'hydro': 127.2, 'solar': 292.48, 'wind': 158.70}, {'thermal': 'Oil, coal and gas'}, ''),
    'UG': ('September 2026', 'ERA', 'https://www.era.go.ug/installed-capacity/', 'Not for commercial use', {'hydro': 1721.7, 'solar': 108.3, 'oil': 100, 'biomass': 188.6}, {}, ''),
    'ZW': ('2025', 'ZERA', 'https://www.zera.co.zw/wp-content/uploads/simple-file-list/Resource-Assessment/Zimbabwe-Energy-compact_web.pdf', NONE, {'hydro': 1050, 'coal': 1680, 'renewable': 232}, {'coal': 'Coal', 'hydro': 'Large hydro', 'renewable': 'Small hydro, solar and biomass'}, ''),
    'MU': ('2025', 'Statistics Mauritius', 'https://statsmauritius.govmu.org/Documents/Statistics/Digests/Energy_Water/Digest_Energy_Yr25_011026.xlsx', ARR,
           {'hydro': 56.5, 'solar': 23.41 + 1.905 + 169.26 + 0.26, 'wind': 1.22 + 9.35, 'oil': 359.6 + 12.3 + 78.4, 'biomass': 3.45, 'thermal': 197.9, 'coal': 32.5}, {'coal': 'Coal', 'biomass': 'Landfill gas', 'thermal': 'Biomass and coal'}, ''),
    'BF': ('2025', 'Ministry of Energy', 'https://www.cns.bf/publications/telecharger/1021/', NONE, {'oil': 368.6 + 50.0 + 1.25, 'hydro': 34.6, 'solar': 233.7}, {}, ''),
    'TR': ('December 2026', 'TEİAŞ', 'https://ytbsbilgi.teias.gov.tr/ytbsbilgi/frm_istatistikler.jsf', NONE,
           {'gas': 24760.485 + 1.95, 'lignite': 10233.774, 'coal': 915.766 + 405.0 + 10465.65, 'oil': 229.612 + 1.04 + 4.736, 'other': 254.619, 'biomass': 2161.82, 'geothermal': 1798.338, 'hydro': 32303.965, 'solar': 29884.775, 'wind_onshore': 15835.268}, {'other': 'Waste heat'}, ''),
    'IT': ('2025', 'Terna', 'https://download.terna.it/terna/03_IMPIANTI%20DI%20GENERAZIONE_new_8def475d1d0fd18.pdf', 'Not for commercial use',
           {'hydro': 23316.6 - 3969.6, 'pumped_storage': 3969.6, 'gas': 49034.0, 'coal': 3546.5, 'oil': 3442.7, 'biomass': 3592.0, 'other': 1040.0, 'geothermal': 771.8, 'wind': 13493.6, 'solar': 43687.4, 'storage': 1779.2}, {}, 'Batteries that share a site with another plant not included'),
    'BG': ('2025', 'ESO', 'https://www.eso.bg/fileObj.php?oid=5908', NONE,
           {'nuclear': 2000, 'lignite': 4119, 'coal': 336, 'gas': 733, 'hydro': 3218, 'wind_onshore': 715, 'solar': 6104, 'biomass': 60, 'storage': 1382}, {'hydro': 'Hydro and pumped storage'}, ''),
    'BA': ('2025', 'DERK', 'https://www.derk.ba/DocumentsPDFs/DERK-Izvjestaj-o-radu-2025-b.pdf', NONE,
           {'hydro': 2128.02 + 171.27, 'coal': 1965, 'wind': 272.4 + 0.10, 'solar': 305.59 + 608.80, 'biomass': 3.39, 'other': 92.85}, {'other': "Factories' own plants"}, ''),
    'RO': ('December 2026', 'ANRE', 'https://anre.ro/puteri-instalate/', NONE,
           {'hydro': 6689.80, 'solar': 4623.08, 'renewable': 4281.86, 'wind': 3342.96, 'gas_or_oil': 2891.81, 'coal': 1520.20, 'nuclear': 1413.00, 'biomass': 112.27 + 28.60, 'waste': 6.03, 'other': 4.10 + 0.05},
           {'renewable': "Prosumers", 'gas_or_oil': 'Gas and oil', 'coal': 'Coal and lignite', 'other': 'Waste heat and geothermal'}, 'Prosumers as of August 2026'),
}


def when(date):
    m, _, y = date.rpartition(' ')
    return int(y), MONTHS.index(m) + 1 if m else 12


def main():
    only = set(sys.argv[2:]) if sys.argv[1:2] == ['--only'] else None
    old = json.loads(OUT.read_text(encoding='utf-8')) if OUT.exists() else {'sources': {}, 'places': {}}
    sources, places, bad = {}, {}, []
    for c, (date, name, url, licence, mw, names, note) in HAND.items():
        if not sum(mw.values()):
            continue
        key = f'hand-{c}'
        sources[key] = {'name': name, 'url': url, 'licence': licence}
        places[c] = {'date': date, 'source': key, 'mw': mw, **({'names': names} if names else {}), **({'note': note} if note else {})}
    with cf.ThreadPoolExecutor(8) as ex:
        jobs = {k: ex.submit(f) for k, (f, _) in READ.items()}
    for k, j in jobs.items():
        sources[k] = READ[k][1]
        try:
            got = j.result()
            print(k, 'ok', ' '.join(f"{c}:{round(sum(p['mw'].values()))}" for c, p in got.items()))
        except Exception as e:
            bad.append(k)
            print(k, 'FAILED', repr(e)[:300])
            got = {c: p for c, p in old['places'].items() if p['source'] == k}
        for c, p in got.items():
            if c in places and when(p['date']) < when(places[c]['date']):
                continue
            check = p.pop('check', 0)
            assert not check or abs(check - sum(p['mw'].values())) < 1, (c, check, p)
            before = old['places'].get(c)
            if before and before['source'] == k and k not in bad and not .7 < sum(p['mw'].values()) / max(1, sum(before['mw'].values())) < 1.5:
                print(c, 'jumped, kept the old figures', sum(before['mw'].values()), sum(p['mw'].values()))
                bad.append(f'{k} {c}')
                p = before
            places[c] = {'date': p['date'], 'source': k, 'mw': p['mw'], **{x: p[x] for x in ('names', 'note') if p.get(x)}}
    for p in places.values():
        p['mw'] = {f: round(v, 1) for f, v in sorted(p['mw'].items(), key=lambda x: -x[1]) if round(v, 1) > 0}
        if 'names' in p:
            p['names'] = {f: n for f, n in p['names'].items() if f in p['mw']}
            if not p['names']:
                del p['names']
    used = {p['source'] for p in places.values()}
    places = dict(sorted(places.items()))
    new = {'sources': {k: v for k, v in sources.items() if k in used}, 'places': places}
    if {k: old.get(k) for k in new} != new:
        OUT.write_text(json.dumps({'updated': dt.date.today().isoformat(), **new}, ensure_ascii=False, separators=(',', ':')).replace('},"', '},\n"') + '\n', encoding='utf-8', newline='\n')
    print(len(places), 'places')
    if bad:
        sys.exit('Failed: ' + ', '.join(bad))


if __name__ == '__main__':
    main()
