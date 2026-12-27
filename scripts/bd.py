"""Bangladesh: public/data/bd/<month>.json (hourly, for the API) and public/data/history/BD.json (per day).

    python scripts/bd.py                        bring the last three days up to date
    python scripts/bd.py --from 2018-01         build every month from then on, newest first (--to 2018-12 stops there)

Source: Power Grid Bangladesh, a page per day with a reading on every hour: the total, then each source, then what comes in
from India (three lines) and Nepal. Load is everything supplied, imports included. The site leaves an intermediate certificate
out, which Cloudflare does not accept, so the Worker cannot read it; here that certificate is added and the site is checked as usual.
"""
import collections
import datetime as dt
import json
import pathlib
import re
import ssl
import sys
import time
import urllib.error
import urllib.request

import history as h

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent / 'public/data/bd'
TZ, DAY, HOUR = dt.timezone(dt.timedelta(hours=6)), dt.timedelta(days=1), dt.timedelta(hours=1)
FUELS = ('gas', 'oil', 'coal', 'hydro', 'solar', 'wind', 'nuclear')
SAFE = ssl.create_default_context()
SAFE.load_verify_locations(HERE / 'bd-ca.pem')


def page(day, tries=4):
    url = f'https://erp.powergrid.gov.bd/w/generations/view_generations?search={day:%d-%m-%Y}'
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'}), timeout=60, context=SAFE) as r:
                return r.read().decode('utf-8', 'replace')
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if k == tries - 1 or (isinstance(e, urllib.error.HTTPError) and e.code in (401, 403)):
                raise
        time.sleep(5 * (k + 1))


def read(day):
    """{ hour: { fuel or 'load': MW } }"""
    time.sleep(0.3)
    out = {}
    for tr in re.findall(r'<tr>(.*?)</tr>', re.sub(r'<!--.*?-->', '', page(day), flags=re.S), flags=re.S):
        c = [x.strip() for x in re.findall(r'<td[^>]*>(.*?)</td>', tr, flags=re.S)]
        if len(c) < 14 or c[0] != f'{day:%d-%m-%Y}' or not re.match(r'\d\d:00', c[1]):
            continue  # the half hour of the evening peak is left out
        try:
            v = [float(x or 0) for x in c[2:14]]
        except ValueError:
            continue
        if v[0] and abs(v[0] - sum(v[1:])) <= 0.15 * v[0]:  # typed in by hand: a slip shows when the parts and the total are far apart
            out[int(c[1][:2])] = {'load': v[0], **dict(zip(FUELS, v[1:]))}
    return day, out


def update(days):
    """Puts these days into the monthly files and the daily history."""
    daily, by = {}, collections.defaultdict(dict)
    for day, got in h.pool(read, [(d,) for d in days], 2):
        by[f'{day:%Y-%m}'][day] = got
        if len(got) >= 22 and day < dt.datetime.now(TZ).date():
            mean = {k: sum(v[k] for v in got.values()) / len(got) for k in ('load', *FUELS)}
            daily[day] = {k: x for k, x in mean.items() if x or k in ('load', 'gas', 'oil', 'coal', 'hydro')}
    OUT.mkdir(parents=True, exist_ok=True)
    for month, got in by.items():
        t0, p = dt.datetime.strptime(month, '%Y-%m').replace(tzinfo=TZ), OUT / f'{month}.json'
        old = json.loads(p.read_text())['zones']['BD'] if p.exists() else {}
        at = {(i, k): x for k, v in old.items() for i, x in enumerate(v) if x is not None}
        for day, hours in got.items():
            at |= {(24 * (day.day - 1) + i, k): x for i, v in hours.items() for k, x in v.items()}
        if not at:
            continue
        size = max(i for i, _ in at) + 1
        keys = [k for k in ('load', *FUELS) if k in ('load', 'gas', 'oil', 'coal', 'hydro') or any(at.get((i, k)) for i in range(size))]
        p.write_text(json.dumps({'t0': f'{t0.astimezone(h.UTC):%Y-%m-%dT%H:%MZ}', 'zones': {'BD': {k: [at.get((i, k)) for i in range(size)] for k in keys}}}, separators=(',', ':')))
    if daily:
        h.save('BD', {**h.load('BD'), **daily})


def main(args):
    today = dt.datetime.now(TZ).date()
    if '--from' not in args:
        return update([today - i * DAY for i in range(3)])
    pick = lambda name, other: dt.date.fromisoformat(args[args.index(name) + 1] + '-01') if name in args else other
    first, month = pick('--from', None), pick('--to', today.replace(day=1))
    while month >= first:
        update([d for d in (month + i * DAY for i in range(31)) if d.month == month.month and d <= today])
        month = (month - DAY).replace(day=1)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
