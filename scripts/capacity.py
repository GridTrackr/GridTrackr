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
EU = 'BA BE BG CY CZ DK EE FI GE GR HR HU IE IT LT LU LV NO PL RO SE SI TR'.split()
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
        if wind and abs(on + off - wind) < 2:
            mw['wind_onshore'], mw['wind_offshore'] = on, off
        else:
            mw['wind'] = wind  # not split, or a split that does not add up
        mw['solar'] = v('RA410', g, y) + v('RA420', g, y)
        assert abs(sum(mw.values()) - v('TOTAL', g, y)) < 60, (c, y, sum(mw.values()), v('TOTAL', g, y))
        out[c] = {'date': y, 'mw': {f: x for f, x in mw.items() if x >= 1}, 'names': {'biomass': 'Biomass and waste', 'coal': 'Coal', **({'unsplit': 'Oil shale, gas, biomass and waste'} if c == 'EE' else {})}}
    return out


# ---------- Germany: Bundesnetzagentur, once a year ----------
SMARD = {3000189: 'biomass', 3000186: 'wind_onshore', 3000188: 'solar', 3000194: 'other', 3000198: 'gas', 3000207: 'other', 3003792: 'hydro', 3004072: 'lignite', 3004073: 'nuclear',
         3004074: 'pumped_storage', 3004075: 'coal', 3004076: 'wind_offshore'}
COLS = {'Biomass': 'biomass', 'Hydropower': 'hydro', 'Wind offshore': 'wind_offshore', 'Wind onshore': 'wind_onshore', 'Photovoltaics': 'solar', 'Other renewable': 'other', 'Nuclear': 'nuclear',
        'Lignite': 'lignite', 'Hard coal': 'coal', 'Fossil gas': 'gas', 'Hydro pumped storage': 'pumped_storage', 'Other conventional': 'other'}


def smard():
    y = dt.date.today().year
    for y in (y, y - 1):
        t = int(dt.datetime(y - 1, 12, 31, 23, tzinfo=dt.timezone.utc).timestamp() * 1000)  # midnight in Germany
        form = {'request_form': [{'format': 'CSV', 'moduleIds': list(SMARD), 'region': 'DE', 'timestamp_from': t, 'timestamp_to': t + 86399999, 'type': 'discrete', 'language': 'en', 'resolution': 'year'}]}
        r = list(csv.reader(io.StringIO(raw('https://www.smard.de/nip-download-manager/nip/download/market-data', json.dumps(form).encode(), {'Content-Type': 'application/json'}).decode('utf-8-sig')), delimiter=';'))
        mw = collections.Counter()
        for h, x in zip(r[0][2:], r[1][2:] if len(r) > 1 else []):
            if x not in ('-', ''):
                mw[COLS[h.split(' [')[0]]] += float(x.replace(',', ''))
        if mw['solar'] and mw['gas']:
            return {'DE': {'date': str(y), 'mw': dict(mw)}}


# ---------- France and its islands ----------
def rte():
    r = get('https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/parc-prod-par-filiere/records?limit=1&order_by=annee%20desc')['results'][0]
    low = {k.lower(): v for k, v in r.items()}
    pick = lambda w: float(str(low[f'parc_{w}'] or 0).replace(',', '.'))
    return {'FR': {'date': str(low['annee'])[:4], 'mw': {'nuclear': pick('nucleaire'), 'oil': pick('fioul'), 'coal': pick('charbon'), 'gas': pick('gaz'), 'hydro': pick('hydraulique'), 'solar': pick('solaire'), 'wind': pick('eolien'), 'biomass': pick('bioenergie')},
                   'names': {'biomass': 'Biomass and waste', 'hydro': 'Hydro and pumped storage'}}}


ISLES = {'GP': 'Guadeloupe', 'GF': 'Guyane', 'COR': 'Corse'}  # Réunion's thermal plants stand in the register more than once (Le Port, Saint-Louis, Sainte-Marie), so it has no figure
FIL = {'Bioénergies': 'biomass', 'Eolien': 'wind', 'Hydraulique': 'hydro', 'Solaire': 'solar', 'Stockage non hydraulique': 'storage', 'Thermique non renouvelable': 'oil', 'Géothermie': 'geothermal'}


def odre():
    base = 'https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/registre-national-installation-production-stockage-electricite-agrege'
    when = get(base)['metas']['default']['modified'][:10]
    out = {}
    for c, name in ISLES.items():
        q = urllib.parse.urlencode({'select': 'filiere,gestionnaire,sum(puismaxinstallee) as kw', 'where': f'region="{name}"', 'group_by': 'filiere,gestionnaire', 'limit': 100})
        mw = collections.Counter()
        for r in get(f'{base}/records?{q}')['results']:
            if r['gestionnaire'] != 'RTE':  # plants in mainland France that are filed under an island by mistake
                mw[FIL[r['filiere']]] += r['kw'] / 1000
        out[c] = {'date': month(when[:4], when[5:7]), 'mw': dict(mw), 'names': {'biomass': 'Biomass and waste'}}
    return out


# ---------- United Kingdom: DESNZ, once a year ----------
def uk():
    import openpyxl
    page = lambda s: json.dumps(get(f'https://www.gov.uk/api/content/government/statistics/{s}'))
    link = lambda t, n: re.search(rf'https://assets\.publishing\.service\.gov\.uk/[^"\\]*/{n}[^"\\/]*\.xlsx', t, re.I).group(0)
    a = openpyxl.load_workbook(io.BytesIO(raw(link(page('electricity-chapter-5-digest-of-united-kingdom-energy-statistics-dukes'), r'DUKES_5\.7'))), data_only=True)['5.7']
    b = openpyxl.load_workbook(io.BytesIO(raw(link(page('energy-trends-section-6-renewables'), r'ET_6\.1'))), data_only=True)['Annual']
    rows = [[c for c in r if c is not None] for r in a.iter_rows(values_only=True)]
    y = next(str(r[-1]).strip() for r in rows if r and str(r[0]).startswith('Generator Type'))
    big = {str(r[1]).strip(): r[-1] for r in rows if len(r) > 3 and r[0] == 'All generating companies'}
    ren, col = {}, None
    for r in b.iter_rows(values_only=True):
        if str(r[0]).startswith('CUMULATIVE INSTALLED CAPACITY'):
            col = next(i for i, c in enumerate(r) if str(c).strip()[:4] == y)
        elif col and r[0]:
            ren[re.sub(r'\[.*', '', str(r[0])).strip()] = r[col]
            if r[0] == 'TOTAL':
                break
    bio = ['Landfill gas', 'Sewage sludge digestion', 'Energy from waste', 'Animal Biomass (non-AD)', 'Anaerobic digestion', 'Plant biomass', 'Liquid biofuels']
    mw = {'coal': big['Coal fired'], 'oil': big['Oil fired'], 'gas': big['Gas fired'], 'nuclear': big['Nuclear stations'], 'pumped_storage': big['Pumped hydro'], 'other': big['Other fossil fuels'],
          'wind_onshore': ren['Onshore wind'], 'wind_offshore': ren['Offshore wind - seabed'] + ren['Offshore wind - floating'], 'tidal': ren['Shoreline wave / tidal'], 'solar': ren['Solar photovoltaics'],
          'hydro': ren['Small scale hydro'] + ren['Large scale hydro'], 'biomass': sum(ren[k] for k in bio)}
    return {'GB': {'date': y, 'mw': mw, 'names': {'biomass': 'Biomass and waste', 'tidal': 'Wave and tidal'}, 'note': 'Batteries not included'}}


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


READ = {
    'eurostat': (eurostat, {'name': 'Eurostat', 'url': 'https://ec.europa.eu/eurostat/databrowser/view/nrg_inf_epc', **CC}),
    'smard': (smard, {'name': 'Bundesnetzagentur | SMARD.de', 'url': 'https://www.smard.de', **CC}),
    'rte': (rte, {'name': 'RTE / ODRÉ', 'url': 'https://odre.opendatasoft.com/explore/dataset/parc-prod-par-filiere/', **LO}),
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
    'TW': ('December 2026', 'Taiwan Power Company', 'https://data.gov.tw/dataset/8931', 'Open Government Data License', {'total': 61510}, {}, ''),
    'TN': ('2021', 'INS', 'https://www.ins.tn/statistiques/147', 'Open data, commercial use allowed', {'gas_or_oil': 660 + 2083 + 2879, 'hydro': 62, 'wind': 240}, {'gas_or_oil': 'Gas and oil'}, 'Solar not included'),
    'JP': ('March 2026', 'OCCTO', 'https://www.occto.or.jp/en/assets/information_disclosure/supply_plan/files/2026_Aggregation_of_Electricity_Supply_Plan_260805.pdf', ARR,
           {'coal': 51380, 'gas': 78450, 'oil': 12200, 'nuclear': 33080, 'hydro': 22140, 'pumped_storage': 27340, 'wind': 6840, 'solar': 80190, 'geothermal': 510, 'biomass': 7180, 'waste': 1350, 'storage': 660, 'other': 2310}, {'coal': 'Coal', 'oil': 'Oil and other'}, ''),
    'CN': ('November 2026', 'National Energy Administration', 'https://www.nea.gov.cn/20261224/824aa8efe2e04c9c827b4e6d833a9574/c.html', NONE, {'solar': 1340000, 'wind': 720000, 'rest': 4200000 - 1340000 - 720000}, {}, ''),
    'IN': ('November 2026', 'Central Electricity Authority', 'https://cea.nic.in/installed-capacity-report/?lang=en', NONE,
           {'coal': 225068, 'lignite': 6370, 'gas': 19144, 'oil': 288, 'hydro': 52315 + 5189, 'wind': 59769, 'solar': 180537, 'biomass': 10869, 'waste': 1018, 'nuclear': 8780}, {'hydro': 'Hydro and pumped storage'}, ''),
    'BD': ('November 2026', 'Bangladesh Power Development Board', 'https://bpdb.gov.bd/pages/static-pages/6922db6e933eb65569e0a1bc', NONE, {'total': 29088 - 2696}, {}, ''),
    'LK': ('2025', 'Ceylon Electricity Board', 'https://www.ceb.lk/front_img/img_reports/1783569007SD-2025-Finalized-(Web-Edition).pdf', NONE,
           {'hydro': 1530 + 437, 'oil': 727 + 582, 'coal': 900, 'wind': 104 + 163, 'solar': 307, 'renewable': 64}, {'coal': 'Coal', 'renewable': 'Other renewables'}, 'Rooftop solar not included'),
    'BT': ('June 2025', 'Bhutan Power System Operator', 'https://bpso.bt/reports/report_download/446', ARR, {'hydro': 3464 + 8.1, 'oil': 8.9, 'wind': 0.6}, {}, ''),
    'PK': ('June 2024', 'NEPRA', 'https://nepra.org.pk/publications/State%20of%20Industry%20Reports/State%20of%20Industry%20Report%202024.pdf', 'For information and research only',
           {'thermal': 25490 + 2816 + 366 + 94, 'hydro': 10635, 'nuclear': 3620, 'wind': 1838, 'solar': 680 + 100, 'biomass': 249}, {'thermal': 'Gas, coal and oil'}, 'Rooftop solar not included'),
    'KZ': ('January 2025', 'KEGOC', 'https://ar2024.kegoc.kz/en/industry-structure.html', ARR, {'coal': 13592.0, 'gas_or_oil': 4039.5 + 2109.3, 'wind': 1525.7, 'solar': 1216.6, 'hydro': 2830.0, 'biomass': 1.1}, {'coal': 'Coal', 'gas_or_oil': 'Gas and oil'}, ''),
    'TJ': ('December 2026', 'Ministry of Energy and Water Resources', 'https://mewr.tj/?lang=tj&p=9413', ARR, {'total': 7083}, {}, ''),
    'MN': ('August 2026', 'Ministry of Energy', 'https://energy.gov.mn/post/179262', ARR, {'total': 1936}, {}, ''),
    'MO': ('2026', 'CEM', 'https://www.cem-macau.com/en/about-cem/company-profile/operation/', ARR, {'oil': 271.4, 'gas': 136.4}, {}, "CEM's own plants only"),
    'TH': ('2025', 'EPPO', 'https://www.eppo.go.th/?p=27591', NONE, {'total': 49962.11 - 6234.90}, {}, ''),
    'VN': ('2026', 'EVN', 'https://en.evn.com.vn/d/en-US/news/EVN-ensures-power-supply-achieves-and-surpasses-multiple-2026-plan-targets-60-163-501856', 'Reuse with credit', {'total': 90545}, {}, ''),
    'BN': ('2024', 'Department of Economic Planning and Statistics', 'https://www.deps.gov.bn/wp-content/uploads/2025/10/BDKI-2024.pdf', NONE, {'total': 1048.4}, {}, ''),
    'PA': ('June 2026', 'ASEP', 'https://asep.gob.pa/wp-content/uploads/electricidad/estadisticas_mensuales/2026/JUNIO_2026.pdf', 'Reuse with credit',
           {'hydro': 620.0 + 1227.57, 'gas': 1051, 'coal': 300, 'oil': 580.64 + 234.33, 'wind': 336, 'solar': 770.65}, {'coal': 'Coal'}, ''),
    'EC': ('September 2026', 'ARCONEL', 'https://arconel.gob.ec/balance-nacional-de-energia-electrica/', NONE,
           {'hydro': 5373.858, 'wind': 71.15, 'solar': 29.128, 'biomass': 156.05 + 11.12, 'gas_or_oil': 3789.687}, {'gas_or_oil': 'Oil and gas'}, ''),
    'BO': ('2025', 'CNDC', 'https://www.cndc.bo/wp-content/uploads/memorias/memyres_2025.pdf', ARR, {'gas': 1651.34 + 722.91, 'hydro': 715.81, 'wind': 135, 'solar': 167.58, 'biomass': 125, 'oil': 13.26}, {}, ''),
    'CR': ('2025', 'ICE', 'https://apps.grupoice.com/CenceWeb/documentos/3/3008/27/R01-PDOCSE-07%20Informe_Atenci%C3%B3n%20demanda%20y%20producci%C3%B3n_2025_v2_firmado.pdf', NONE,
           {'hydro': 2341.7, 'wind': 436.7, 'thermal': 531.0, 'geothermal': 262.7, 'biomass': 71.0, 'solar': 15.5}, {'thermal': 'Fossil fuels'}, ''),
    'DO': ('May 2026', 'Ministry of Energy and Mines', 'https://mem.gob.do/wp-content/uploads/2026/07/05.-Boletin-Informativo-Generacion-y-Gestion-Energia-Mayo-2026.pdf', ARR,
           {'gas': 2268, 'solar': 1717, 'oil': 1195 + 100, 'coal': 1064, 'hydro': 623, 'wind': 483, 'biomass': 30}, {'coal': 'Coal'}, ''),
    'NI': ('2023', 'Ministry of Energy and Mines', 'https://www.mem.gob.ni/wp-content/uploads/2024/09/Anuario-Estadistico-Electrico-2023.pdf', NONE,
           {'oil': 882.90, 'biomass': 218.20, 'wind': 186.20, 'geothermal': 165.44, 'hydro': 158.31, 'solar': 16.29}, {}, ''),
    'GT': ('2024', 'CNEE', 'https://cnee.gob.gt/wp-content/uploads/2025/08/Compendio-Estadistico-2024-2025-V-T-F-2_compressed-1.pdf', NONE, {'total': 3559.18}, {}, 'Effective capacity'),
    'MX': ('2023', 'SENER / CENACE', 'https://www.cenace.gob.mx/Docs/16_MARCOREGULATORIO/Prodecen/19%202024-2038%20Anexos.pdf', 'Not for commercial use',
           {'gas_or_oil': 35178 + 11300 + 3888 + 729 + 2322, 'coal': 5463, 'nuclear': 1608, 'hydro': 12612, 'geothermal': 976, 'wind': 7055, 'solar': 7469, 'biomass': 407}, {'coal': 'Coal', 'gas_or_oil': 'Gas and oil'}, 'Rooftop solar not included'),
    'NG': ('March 2026', 'NERC', 'https://nerc.gov.ng/wp-content/uploads/2026/07/2026_Q1-Report.pdf', ARR, {'hydro': 578 + 760 + 600 + 700 + 40, 'gas': 13625 - 2678}, {}, 'Plants on the grid only'),
    'KE': ('2025', 'KNBS', 'https://www.knbs.or.ke/wp-content/uploads/2026/12/2026-Statistical-Abstract.pdf', 'CC BY-NC', {'hydro': 839.7, 'oil': 606.8, 'geothermal': 940.0, 'wind': 436.1, 'solar': 212.5, 'biomass': 2.0}, {}, ''),
    'EG': ('June 2024', 'EEHC', 'https://www.eehc.gov.eg/CMSEehc/Files/AnnualReport2024En.pdf', NONE, {'gas_or_oil': 2843.81 + 18178.5 + 32281.87, 'hydro': 2832, 'solar': 1674, 'wind': 1884.32}, {'gas_or_oil': 'Gas and oil'}, ''),
    'GH': ('2025', 'Energy Commission', 'https://www.energycom.gov.gh/index.php/planning/energy-statistics', NONE, {'gas_or_oil': 4073, 'hydro': 1584, 'renewable': 183}, {'gas_or_oil': 'Gas and oil', 'renewable': 'Other renewables'}, ''),
    'SN': ('2023', 'Senelec', 'https://www.senelec.sn/media/rapports/pdf/rapport-annuel-senelec-2023-vf-ok1745314522.pdf', NONE, {'thermal': 1413.43, 'hydro': 121.0, 'solar': 267.01, 'wind': 158.70}, {'thermal': 'Oil, coal and gas'}, ''),
    'UG': ('September 2026', 'ERA', 'https://www.era.go.ug/installed-capacity/', 'Not for commercial use', {'hydro': 1721.7, 'solar': 108.3, 'oil': 100, 'biomass': 188.6}, {}, ''),
    'ZW': ('2025', 'ZERA', 'https://www.zera.co.zw/wp-content/uploads/simple-file-list/Resource-Assessment/Zimbabwe-Energy-compact_web.pdf', NONE, {'hydro': 1050, 'coal': 1680, 'renewable': 232}, {'coal': 'Coal', 'hydro': 'Large hydro', 'renewable': 'Small hydro, solar and biomass'}, ''),
    'MU': ('2025', 'Statistics Mauritius', 'https://statsmauritius.govmu.org/Documents/Statistics/Digests/Energy_Water/Digest_Energy_Yr25_011026.xlsx', ARR,
           {'hydro': 56.5, 'solar': 23.41 + 1.905 + 169.26 + 0.26, 'wind': 1.22 + 9.35, 'oil': 359.6 + 12.3 + 78.4, 'biomass': 3.45, 'thermal': 197.9, 'coal': 32.5}, {'coal': 'Coal', 'biomass': 'Landfill gas', 'thermal': 'Biomass and coal'}, ''),
    'BF': ('2025', 'Ministry of Energy', 'https://www.cns.bf/publications/telecharger/1021/', NONE, {'oil': 368.6 + 50.0 + 1.25, 'hydro': 34.6, 'solar': 233.7}, {}, ''),
}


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
