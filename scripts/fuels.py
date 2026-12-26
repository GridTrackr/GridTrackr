"""Which fuels are inside figures that grid operators do not split ("thermal", "all other sources"), per month.

    python scripts/fuels.py      writes public/data/fuels.json

Source: Eurostat, net electricity generation by type of fuel, monthly (nrg_cb_pem), in GWh. Free to reuse, also commercially,
with the source named. About two months behind. Run by the daily job.
"""
import json
import pathlib
import urllib.parse
import urllib.request

OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/fuels.json'
COUNTRIES = {'BG': 'BG', 'CZ': 'CZ', 'DK': 'DK', 'EE': 'EE', 'FI': 'FI', 'IE': 'IE', 'LT': 'LT', 'PL': 'PL', 'SE': 'SE', 'SI': 'SI'}
# "waste" is what Eurostat calls other non-renewable combustible fuels.
FUELS = {'C0000': 'coal', 'G3000': 'gas', 'O4000XBIO': 'oil', 'CF_R': 'biomass', 'CF_NR_OTH': 'waste', 'RA100': 'hydro', 'RA300': 'wind', 'RA400': 'solar'}


def main():
    q = [('format', 'JSON'), ('lang', 'EN'), ('unit', 'GWH'), ('sinceTimePeriod', '2018-01')] + [('geo', g) for g in COUNTRIES] + [('siec', s) for s in FUELS]
    url = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/nrg_cb_pem?' + urllib.parse.urlencode(q)
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}), timeout=90) as r:
        j = json.load(r)
    pos = {d: j['dimension'][d]['category']['index'] for d in j['id']}

    def value(**at):
        i = 0
        for d, n in zip(j['id'], j['size']):
            i = i * n + pos[d][at.get(d, next(iter(pos[d])))]
        return j['value'].get(str(i))
    months = sorted(pos['time'])
    out = {}
    for cc, geo in COUNTRIES.items():
        out[cc] = {}
        for m in months:
            v = {name: value(geo=geo, time=m, siec=s) for s, name in FUELS.items()}
            if v['biomass'] is not None:  # a month that is out
                out[cc][m] = {k: round(x, 1) for k, x in v.items() if x and x > 0}
    if any(len(v) < 24 for v in out.values()):
        raise SystemExit('Eurostat sent too little: file left as it was')
    OUT.write_text(json.dumps({'source': 'Eurostat', 'url': 'https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_pem', 'unit': 'GWh', 'countries': out}, separators=(',', ':')) + '\n', encoding='utf-8')
    for cc, v in out.items():
        print(cc, len(v), 'months to', max(v))


if __name__ == '__main__':
    main()
