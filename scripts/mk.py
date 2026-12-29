"""North Macedonia: public/data/mk/<month>.json (hourly, for the API) and public/data/history/MK.json (per day).

MEPSO puts up one PDF per day, the day after, with MWh per hour (01:00 is the hour that ends then) for each group of plants on its grid,
what it takes in from local grids, what it delivers, its losses and the exchange with other countries. They go back to March 2026, with days missing.

    python scripts/mk.py                    this month and the last one: only the days we do not have yet
    python scripts/mk.py --from 2026-03     from an earlier month on

Needs pypdf. The files are read by position, so every figure is checked: groups must add up to MEPSO's own totals, hour by hour.
"""
import collections
import concurrent.futures
import datetime as dt
import importlib.util
import io
import json
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zoneinfo

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('history', HERE / 'history.py')
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
OUT, DAY, TZ = HERE.parent / 'public/data/mk', dt.timedelta(days=1), zoneinfo.ZoneInfo('Europe/Skopje')
# The rows of figures from top to bottom: hydro, lignite and oil (one figure), gas, wind, solar, own-use producers, from local grids, all of these,
# to large users, to local grids, both, losses, in from abroad, out to abroad.
FUELS = ('hydro', 'thermal', 'gas', 'wind', 'solar', 'other', 'other')
NUM = re.compile(r'-?\d{1,3}(\.\d{3})*,\d+$')


def utc(day):
    return dt.datetime.combine(day, dt.time(), TZ).astimezone(h.UTC)


def figures(pdf):
    import logging
    import pypdf
    logging.getLogger('pypdf').setLevel(logging.CRITICAL)  # it reports every slip in a broken file
    lines = collections.defaultdict(list)

    def see(text, cm, tm, font, size):
        if NUM.match(text.strip()):
            lines[round(tm[4] * cm[1] + tm[5] * cm[3] + cm[5])].append((tm[4] * cm[0] + tm[5] * cm[2] + cm[4], float(text.strip().replace('.', '').replace(',', '.'))))
    pypdf.PdfReader(io.BytesIO(pdf)).pages[0].extract_text(visitor_text=see)
    rows, last = [], None
    for y in sorted(lines, reverse=True):  # a figure can sit a point lower than the rest of its row
        if last is None or last - y > 2:
            rows.append([])
        rows[-1] += lines[y]
        last = y
    return [[v for _, v in sorted(r)] for r in rows if len(r) > 20]


def read(pdf, n):
    """{ fuel or 'load': [MW per hour] } of a day with n hours."""
    rows = figures(pdf)
    if len(rows) != 14 or any(len(r) != n + 1 for r in rows):
        raise ValueError(f'{len(rows)} rows of {sorted({len(r) for r in rows})} figures')
    if any(abs(r[0] - sum(r[1:])) > 1.5 + 0.002 * abs(r[0]) for r in rows):
        raise ValueError('hours do not add up to the day')
    r = [x[1:] for x in rows]
    for i in range(n):
        if abs(sum(x[i] for x in r[:7]) - r[7][i]) > 1 or abs(r[8][i] + r[9][i] - r[10][i]) > 1 or abs(r[7][i] + r[12][i] - r[13][i] - r[10][i] - r[11][i]) > 2:
            raise ValueError(f'hour {i + 1} does not add up')
    out = {'load': [round(a + b, 1) for a, b in zip(r[10], r[11])]}
    for f, x in zip(FUELS, r):
        out[f] = [round(a + max(0, b), 1) for a, b in zip(out.get(f, [0] * n), x)]
    return out


def fetch(day):
    url = 'https://www.mepso.com.mk' + urllib.parse.quote(f'/files/mk/dnevni/Информација за {day:%d.%m.%Y}.pdf')
    time.sleep(0.5)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)', 'Accept': '*/*'}), timeout=60) as r:
            got = r.read()
        return day, read(got, round((utc(day + DAY) - utc(day)).total_seconds() / 3600))
    except urllib.error.HTTPError as e:
        if e.code != 404:  # 404: no file for that day
            print(day, 'answered', e.code, file=sys.stderr, flush=True)
    except Exception as e:  # a broken file or one that does not add up: that day stays empty
        print(day, repr(e)[:120], file=sys.stderr, flush=True)
    return day, None


def main(args):
    if 'MK' in h.off():
        return 0
    today = dt.datetime.now(TZ).date()
    month = dt.date.fromisoformat(args[args.index('--from') + 1] + '-01') if '--from' in args else (today.replace(day=1) - DAY).replace(day=1)
    OUT.mkdir(parents=True, exist_ok=True)
    days = {}
    while month <= today:
        after, p = (month + 32 * DAY).replace(day=1), OUT / f'{month:%Y-%m}.json'
        size, t0 = round((utc(after) - utc(month)).total_seconds() / 3600), utc(month)
        old = json.loads(p.read_text())['zones']['MK'] if p.exists() else {}
        span = [month + i * DAY for i in range((min(after, today) - month).days)]
        at = lambda d: round((utc(d) - t0).total_seconds() / 3600)
        have = {d: {f: v[at(d):at(d + DAY)] for f, v in old.items()} for d in span if old and old['load'][at(d):at(d) + 1] not in ([], [None])}
        with concurrent.futures.ThreadPoolExecutor(3) as ex:
            got = {d: v for d, v in ex.map(fetch, [d for d in span if d not in have]) if v}
        if got:
            have |= got
            end = at(max(have) + DAY)
            series = {f: [None] * end for f in sorted({*FUELS, 'load'})}
            for d, v in have.items():
                for f in series:
                    series[f][at(d):at(d + DAY)] = v[f]
            p.write_text(json.dumps({'t0': f'{t0:%Y-%m-%dT%H:%MZ}', 'zones': {'MK': series}}, separators=(',', ':')))
        days |= {d: {f: sum(x) / len(x) for f, x in v.items()} for d, v in have.items()}
        print(f'{month:%Y-%m}', len(have), 'of', len(span), 'days,', len(got), 'new', flush=True)
        month = after
    if days:
        h.save('MK', {**h.load('MK'), **days})
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
