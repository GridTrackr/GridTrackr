"""Which fuels are inside figures that grid operators do not split ("thermal", "all other sources").

    python scripts/fuels.py          writes public/data/fuels.json; adds Brazil's newest full month if it is missing
    python scripts/fuels.py --br 12  reads Brazil's last twelve full months

Sources, in GWh: Eurostat, net electricity generation by type of fuel, monthly (nrg_cb_pem, about two months behind), and yearly
gross generation (nrg_ind_pehcf) for Norway and Estonia, whose monthly figures do not name the fuels. Free to reuse, also commercially,
with the source named. Brazil: ONS, generation per plant (CC BY). Run by the daily job.
"""
import collections
import concurrent.futures
import csv
import datetime as dt
import io
import json
import pathlib
import sys
import urllib.parse
import urllib.request

OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/fuels.json'
# Shares read by hand from official reports for countries without a statistics service like these: month by month, or by year. A figure per quarter, or per
# year that starts in another month, is there as equal months, with a note. Add to it when a new report is out.
BY_HAND = pathlib.Path(__file__).resolve().parent / 'shares.json'
COUNTRIES = ['BA', 'BG', 'CY', 'CZ', 'DK', 'EE', 'FI', 'HR', 'IE', 'IT', 'LT', 'LV', 'SE', 'SI']
# "waste" is what Eurostat calls other non-renewable combustible fuels.
FUELS = {'C0000': 'coal', 'G3000': 'gas', 'O4000XBIO': 'oil', 'CF_R': 'biomass', 'CF_NR_OTH': 'waste', 'RA100': 'hydro', 'RA300': 'wind', 'RA400': 'solar'}
# The yearly fuels are finer. In Estonia the gas from coke ovens and gas works is made from oil shale.
YEARLY = {'NO': {'G3000': 'gas', 'O4000XBIO': 'oil', 'R5110-5150_W6000RI': 'biomass', 'R5300': 'biomass', 'W6210': 'waste', 'W6220': 'waste', 'C0350-0370': 'other'},
          'EE': {'S2000': 'oil_shale', 'C0350-0370': 'oil_shale', 'G3000': 'gas', 'O4000XBIO': 'oil', 'W6220': 'waste', 'R5110-5150_W6000RI': 'biomass', 'R5300': 'biomass', 'W6210': 'biomass'}}
# China's statistics bureau gives one monthly figure for everything that is burnt. The China Electricity Council's yearly reports have the shares of coal and of
# non-fossil sources in all generation (non-fossil in 2023 and 2024: worked back from the growth the next report gives), the National Energy Administration has biomass in TWh. What is left is gas, oil and waste heat. In GWh; add a year each February.
#         all generation, TWh; coal %; non-fossil % (biomass included); biomass, TWh
CHINA = {'2022': (8690, 58.4, 36.2, 182.4), '2023': (9460, 57.9, 35.9, 198.0), '2024': (9910, 54.8, 39.5, 208.3), '2025': (10420, 51.1, 42.9, 224.7)}
BRAZIL = {'Gás': 'gas', 'Carvão': 'coal', 'Biomassa': 'biomass', 'Nuclear': 'nuclear', 'Resíduos Industriais': 'waste', 'Óleo Combustível': 'oil', 'Óleo Diesel': 'oil', 'Multi-Combustível Diesel/Óleo': 'oil'}
AGENT = {'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}


def eurostat(dataset, query):
    """[({'geo': ..., 'time': ..., 'siec': ...}, value), ...]"""
    url = f'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/{dataset}?' + urllib.parse.urlencode([('format', 'JSON'), ('lang', 'EN'), ('unit', 'GWH')] + query)
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=90) as r:
        j = json.load(r)
    codes = {d: sorted(j['dimension'][d]['category']['index'], key=j['dimension'][d]['category']['index'].get) for d in j['id']}
    out = []
    for i, v in j['value'].items():
        i, at = int(i), {}
        for d, n in zip(reversed(j['id']), reversed(j['size'])):
            i, k = divmod(i, n)
            at[d] = codes[d][k]
        out.append((at, v))
    return out


def brazil(month):
    """One month of generation per plant and hour, about 65 MB, added up by fuel while it is read."""
    url = f'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/geracao_usina_2_ho/GERACAO_USINA-2_{month.replace("-", "_")}.csv'
    sums = collections.Counter()
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=60) as r:
        for x in csv.DictReader(io.TextIOWrapper(r, 'utf-8'), delimiter=';'):
            if x['nom_tipousina'] in ('TÉRMICA', 'NUCLEAR'):
                sums[BRAZIL.get(x['nom_tipocombustivel'], 'other')] += float(x['val_geracao'] or 0) / 1000
    return {k: round(v, 1) for k, v in sums.items() if v > 0}


def estonia(months, years):
    """Estonia's months have everything fossil in one figure ("waste" here): it is shared out by the proportions of the year. Before 2020 only the years have the fuels."""
    out, notes, fossil = {}, {}, ('oil_shale', 'gas', 'oil', 'waste')
    for m, v in months.items():
        y = m[:4] if m[:4] in years else max(years)
        if 'waste' in v:
            whole = sum(years[y].get(f, 0) for f in fossil)
            out[m] = {**v, **{f: round(v['waste'] * years[y].get(f, 0) / whole, 2) for f in fossil}}
            notes[m] = {f: f"part of {v['waste']} GWh from fossil fuels and waste, by the proportions of {y}" for f in fossil}
        else:
            out[m] = {**v, **{f: round(x / 12, 1) for f, x in years[y].items()}}
            notes[m] = {f: f'a twelfth of {y}' for f in years[y]}
    return out, notes


def china():
    """The figures per year for the split, and in words where each comes from: shown when an estimate is clicked."""
    years = {y: {'coal': round(all_ * coal * 10, 1), 'biomass': bio * 1000, 'rest': round(all_ * (100 - clean - coal) * 10, 1)} for y, (all_, coal, clean, bio) in CHINA.items()}
    notes = {y: {'coal': f'{coal}% of all {all_:,} TWh generated', 'thermal': f'what is left of all {all_:,} TWh after {coal}% coal and {clean}% non-fossil'} for y, (all_, coal, clean, bio) in CHINA.items()}
    return years, notes


def main(args):
    had = json.loads(OUT.read_text(encoding='utf-8')) if OUT.exists() else {}
    out = {c: collections.defaultdict(dict) for c in COUNTRIES}
    for at, v in eurostat('nrg_cb_pem', [('sinceTimePeriod', '2018-01')] + [('geo', c) for c in COUNTRIES] + [('siec', s) for s in FUELS]):
        out[at['geo']][at['time']][at['siec']] = v
    # a month is out once it has a figure for renewable fuels
    out = {c: {m: {FUELS[s]: round(x, 1) for s, x in v.items() if x > 0} for m, v in sorted(ms.items()) if 'CF_R' in v} for c, ms in out.items()}
    if any(len(v) < 24 for v in out.values()):
        raise SystemExit('Eurostat sent too little: file left as it was')
    yearly = {}
    for c, fuels in YEARLY.items():
        years = collections.defaultdict(collections.Counter)
        for at, v in eurostat('nrg_ind_pehcf', [('geo', c), ('nrg_bal', 'GEP'), ('operator', 'TOTAL'), ('plants', 'TOTAL'), ('sinceTimePeriod', '2018')]):
            if fuel(at['siec'], fuels):
                years[at['time']][fuel(at['siec'], fuels)] += v
        yearly[c] = {y: {k: round(x, 1) for k, x in v.items() if x > 0} for y, v in sorted(years.items()) if sum(v.values()) > 0}
        if len(yearly[c]) < 3:
            raise SystemExit('Eurostat sent too little: file left as it was')
    out['EE'], ee = estonia(out['EE'], yearly.pop('EE'))
    yearly['CN'], cn = china()
    br = had.get('countries', {}).get('BR', {})
    want, d = [], dt.date.today().replace(day=1)
    for _ in range(int(args[args.index('--br') + 1]) if '--br' in args else 1):
        d = (d - dt.timedelta(days=1)).replace(day=1)
        want.append(f'{d:%Y-%m}')
    want = [m for m in want if m not in br]
    with concurrent.futures.ThreadPoolExecutor(3) as ex:
        for m, job in [(m, ex.submit(brazil, m)) for m in want]:
            try:
                br[m] = job.result()
            except Exception as e:  # tried again the next day
                print('BR', m, 'failed:', repr(e), file=sys.stderr)
    out['BR'] = dict(sorted(br.items()))
    hand = json.loads(BY_HAND.read_text(encoding='utf-8'))
    OUT.write_text(json.dumps({'source': 'Eurostat; Brazil: ONS; China: CEC and NEA', 'url': 'https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_pem', 'unit': 'GWh', 'countries': {**out, **hand['countries']}, 'yearly': {**yearly, **hand['yearly']}, 'notes': {'CN': cn, 'EE': ee, **hand['notes']}}, separators=(',', ':'), ensure_ascii=False) + '\n', encoding='utf-8')
    for c, v in [*out.items(), *yearly.items()]:
        print(c, len(v), 'to', max(v, default='-'))


def fuel(code, fuels):
    """The fuel of a Eurostat code in the yearly figures, which has every product by itself."""
    code = 'R5110-5150_W6000RI' if code in ('R5100', 'R5290') else 'C0350-0370' if code in ('C0350', 'C0360', 'C0371', 'C0379') else 'O4000XBIO' if code.startswith('O4') else code
    return fuels.get(code)


if __name__ == '__main__':
    main(sys.argv[1:])
