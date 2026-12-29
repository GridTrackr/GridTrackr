"""Greece: public/data/gr/<month>.json (hourly, for the API) and public/data/history/GR.json (per day).

    python scripts/gr.py                 bring the last two months up to date
    python scripts/gr.py --if-new        the same, but only once yesterday is out and not here yet
    python scripts/gr.py --from 2025-07  build every month from then on (--to 2025-12 stops there)

Not before July 2025: until 29 June 2025 IPTO's file of small plants held only about half of them.

Source: IPTO (ADMIE), one spreadsheet per day of each kind, published the next morning.
  SystemRealizationSCADA  output of every plant on the transmission grid, and the load on it
  RESMV                   small renewable and combined heat and power plants on the local grids, which IPTO's load leaves out
"""
import collections
import datetime as dt
import io
import json
import pathlib
import re
import struct
import sys
import time
import zipfile
import zoneinfo
from xml.etree import ElementTree

import history as h

OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/gr'
TZ, DAY = zoneinfo.ZoneInfo('Europe/Athens'), dt.timedelta(days=1)
TOTALS = {'lignite': 'TOTAL LIGNITE|ΣΥΝΟΛΟ ΛΙΓΝΙΤΙΚΩΝ', 'oil': 'TOTAL OIL|ΣΥΝΟΛΟ ΠΕΤΡΕΛΑΙΚΩΝ', 'gas': 'TOTAL GAS|ΣΥΝΟΛΟ Φ. ΑΕΡΙΟΥ', 'hydro': 'TOTAL HYDRO|ΣΥΝΟΛΟ ΥΔΡΟΗΛΕΚΤΡΙΚΩΝ',
          'res': 'TOTAL RES|ΣΥΝΟΛΟ ΑΙΟΛΙΚΩΝ|ΣΥΝΟΛΟ ΑΝΑΝΕΩΣΙΜΩΝ', 'storage': 'TOTAL BESS', 'load': 'ΣΥΝΟΛΙΚΟ ΦΟΡΤΙΟ', 'pumping': 'TOTAL PUMPING'}
SMALL = {'B/A': 'biomass', 'Β/Α': 'biomass', 'ΜΥΗΣ': 'hydro', 'ΣΗΘΥΑ': 'gas', 'Φ/Β': 'solar'}  # biogas and biomass, small hydro, combined heat and power, solar


def cells(b):
    """The sheets of an .xls or .xlsx file (IPTO has used both), each as {(row, column): text or number}."""
    return xlsx(b) if b[:2] == b'PK' else xls(b)


def xlsx(b):
    z, ns, out = zipfile.ZipFile(io.BytesIO(b)), '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}', []
    names = z.namelist()
    shared = [''.join(t.text or '' for t in si.iter(ns + 't')) for si in ElementTree.fromstring(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in names else []
    for n in sorted(n for n in names if re.match(r'xl/worksheets/[^/]+\.xml$', n)):
        s = {}
        for i, row in enumerate(ElementTree.fromstring(z.read(n)).iter(ns + 'row')):
            for j, c in enumerate(row.iter(ns + 'c')):
                at = re.match(r'([A-Z]+)(\d+)', c.get('r') or '')
                col = sum((ord(x) - 64) * 26 ** k for k, x in enumerate(reversed(at[1]))) - 1 if at else j
                v, t = c.find(ns + 'v'), c.get('t')
                x = ''.join(e.text or '' for e in c.iter(ns + 't')) if t == 'inlineStr' else None if v is None or v.text is None else shared[int(v.text)] if t == 's' else v.text if t == 'str' else float(v.text)
                if x is not None:
                    s[int(at[2]) - 1 if at else i, col] = x
        out.append(s)
    return out


def xls(b):
    """Excel 97 (BIFF8): the compound file first, then the records of the workbook in it."""
    size = 1 << struct.unpack_from('<H', b, 30)[0]
    sector = lambda i: b[(i + 1) * size:(i + 2) * size]
    fat = [x for s in struct.unpack_from('<109I', b, 76) if s < 0xFFFFFFFA for x in struct.unpack(f'<{size // 4}I', sector(s))]

    def chain(s):
        o = []
        while s < 0xFFFFFFFA:
            o.append(sector(s))
            s = fat[s]
        return b''.join(o)
    d, w = chain(struct.unpack_from('<I', b, 48)[0]), None
    for i in range(0, len(d), 128):
        if d[i:i + max(0, struct.unpack_from('<H', d, i + 64)[0] - 2)].decode('utf-16le', 'replace') in ('Workbook', 'Book'):
            w = chain(struct.unpack_from('<I', d, i + 116)[0])
    recs, p = [], 0
    while p + 4 <= len(w):
        t, n = struct.unpack_from('<HH', w, p)
        recs.append((t, w[p + 4:p + 4 + n]))
        p += 4 + n
    k = next(i for i, r in enumerate(recs) if r[0] == 0xFC)  # the shared texts, which run on into "continue" records
    parts = [recs[k][1]]
    while recs[k + 1][0] == 0x3C:
        k += 1
        parts.append(recs[k][1])
    texts, at, q = [], 0, 8
    for _ in range(struct.unpack_from('<I', parts[0], 4)[0]):
        if q >= len(parts[at]):
            at, q = at + 1, 0
        left, flags = struct.unpack_from('<HB', parts[at], q)
        q, skip, s = q + 3, 0, ''
        if flags & 8:
            skip += 4 * struct.unpack_from('<H', parts[at], q)[0]
            q += 2
        if flags & 4:
            skip += struct.unpack_from('<I', parts[at], q)[0]
            q += 4
        while left:
            if q >= len(parts[at]):
                at, q = at + 1, 1
                flags = parts[at][0]
            wide = 2 if flags & 1 else 1
            n = min(left, (len(parts[at]) - q) // wide)
            s += parts[at][q:q + n * wide].decode('utf-16le' if wide == 2 else 'latin1', 'replace')
            q, left = q + n * wide, left - n
        while skip:
            n = min(skip, len(parts[at]) - q)
            q, skip = q + n, skip - n
            if skip:
                at, q = at + 1, 0
        texts.append(s)

    def rk(x):
        v = (x - (1 << 32) if x & 0x80000000 else x) >> 2 if x & 2 else struct.unpack('<d', struct.pack('<Q', (x & 0xFFFFFFFC) << 32))[0]
        return v / 100 if x & 1 else v
    out, s = [], None
    for t, r in recs:
        if t == 0x809 and struct.unpack_from('<H', r, 2)[0] == 0x10:
            s = {}
            out.append(s)
        elif s is None or t not in (0xFD, 0x203, 0x27E, 0xBD, 6):
            continue
        else:
            at = struct.unpack_from('<HH', r)
            if t == 0xFD:
                s[at] = texts[struct.unpack_from('<I', r, 6)[0]]
            elif t == 0x203:
                s[at] = struct.unpack_from('<d', r, 6)[0]
            elif t == 0x27E:
                s[at] = rk(struct.unpack_from('<I', r, 6)[0])
            elif t == 0xBD:
                for i in range((len(r) - 6) // 6):
                    s[at[0], at[1] + i] = rk(struct.unpack_from('<I', r, 6 + i * 6)[0])
            elif r[12:14] != b'\xff\xff':
                s[at] = struct.unpack_from('<d', r, 6)[0]
    return out


def big(b, n):
    """One day on the transmission grid: { fuel or 'load': [MW per hour] }. Plants marked (PV) are solar, (CG) combined heat and power, (BM) biomass; the other renewables are wind."""
    s = next(x for x in cells(b) if any(isinstance(v, str) and 'Φ. ΑΕΡΙΟΥ' in v for v in x.values()))
    names = {}
    for (r, c), v in sorted(s.items()):
        if c < 2 and r not in names and isinstance(v, str) and v.strip() and not v.strip().isdigit():
            names[r] = (c, v.strip())
    num = lambda v: v if isinstance(v, (int, float)) else 0
    hours = lambda r: [num(s.get((r, names[r][0] + k))) for k in range(1, n + 1)]
    got = {k: next((hours(r) for r, (_, name) in names.items() if re.match(rx, name)), None) for k, rx in TOTALS.items()}
    if not got['load'] or not got['gas'] or not got['res'] or not any(got['load']):
        raise ValueError('a total is missing')
    end = next(r for r, (_, name) in names.items() if re.match(TOTALS['res'], name))
    first = max(r for r, (_, name) in names.items() if r < end and re.match(TOTALS['hydro'], name))
    of = collections.defaultdict(lambda: [0] * n)
    for r, (_, name) in names.items():
        if first < r < end:
            f = 'solar' if re.search(r'\(PV|_ΦΒ|^ΦΒ_', name) else 'gas' if '(CG' in name else 'biomass' if re.search(r'\(B[MG]', name) else 'hydro' if 'ΜΥΗΣ' in name else 'wind'
            of[f] = [a + v for a, v in zip(of[f], hours(r))]
    of['wind'] = [w + t - sum(o[i] for o in of.values()) for i, (w, t) in enumerate(zip(list(of['wind']), got['res']))]  # any plant without a row of its own
    for k in ('lignite', 'oil', 'gas', 'hydro', 'storage'):
        if got[k]:
            of[k] = [a + max(0, v) for a, v in zip(of[k], got[k])]  # batteries: only what they give back; IPTO's load leaves charging out
    of['load'] = [a - v for a, v in zip(got['load'], got['pumping'] or [0] * n)]
    return dict(of)


def small(b, n):
    """One day on the local grids, from kWh per hour."""
    for s in cells(b):
        head = next((r for (r, _), v in sorted(s.items()) if isinstance(v, str) and 'KWH' in v.upper()), None)
        if head is None:
            continue
        cols = {c: next(f for k, f in SMALL.items() if v.strip().startswith(k)) for (r, c), v in s.items() if r == head and isinstance(v, str) and 'KWH' in v.upper()}
        rows = [r for r in sorted({r for r, _ in s}) if r > head and isinstance(s.get((r, min(cols))), (int, float))][:n]
        if len(cols) == 4 and len(rows) == n:
            return {f: [s.get((r, c), 0) / 1000 for r in rows] for c, f in cols.items()}
    raise ValueError('not every hour is there')


def files(kind, a, b):
    """{ day: address of its newest file }"""
    out = {}
    for f in json.loads(h.text(f'https://www.admie.gr/getOperationMarketFilewRange?dateStart={a}&dateEnd={b}&FileCategory={kind}')):
        d = dt.datetime.strptime(f['file_fromdate'], '%d.%m.%Y').date()
        rank = (dt.datetime.strptime(f['file_published'], '%d.%m.%Y %H:%M'), f['file_path'])
        if a <= d <= b and (d not in out or rank > out[d][0]):
            out[d] = (rank, f['file_path'])
    return {d: p for d, (_, p) in out.items()}


def read(job):
    day, a, b = job
    n = round((dt.datetime.combine(day + DAY, dt.time(), TZ).astimezone(h.UTC) - dt.datetime.combine(day, dt.time(), TZ).astimezone(h.UTC)).total_seconds() / 3600)
    try:
        time.sleep(0.8)  # one file at a time: IPTO turns faster readers away
        x = big(h.text(a), n)
        time.sleep(0.8)
        y = small(h.text(b), n)
    except Exception as e:
        if getattr(e, 'code', 0) == 403:
            raise SystemExit('IPTO refuses: stopped')
        print(day, repr(e)[:120], file=sys.stderr, flush=True)
        return day, None
    for f, v in y.items():
        x[f] = [p + q for p, q in zip(x.get(f, [0] * n), v)]
        x['load'] = [p + q for p, q in zip(x['load'], v)]
    return day, {f: [round(q, 1) for q in v] for f, v in x.items()}


def main(args):
    pick = lambda name, other: dt.date.fromisoformat(args[args.index(name) + 1] + '-01') if name in args else other
    today = dt.datetime.now(TZ).date()
    if '--if-new' in args and (today - DAY in h.load('GR') or today - DAY not in files('RESMV', today - DAY, today - DAY)):
        return print('nothing new')
    month = pick('--from', (today.replace(day=1) - DAY).replace(day=1))
    end, days = pick('--to', today.replace(day=1)), {}
    OUT.mkdir(parents=True, exist_ok=True)
    while month <= end:
        after = (month + 32 * DAY).replace(day=1)
        a, b = (files(k, month, min(after, today) - DAY) for k in ('SystemRealizationSCADA', 'RESMV')) if month < today else ({}, {})
        got = {d: v for d, v in (read((d, a[d], b[d])) for d in sorted(a) if d in b) if v}
        if got:
            t0 = dt.datetime.combine(month, dt.time(), TZ).astimezone(h.UTC)
            last = dt.datetime.combine(max(got) + DAY, dt.time(), TZ).astimezone(h.UTC)
            keys, size = sorted({f for v in got.values() for f in v}), round((last - t0).total_seconds() / 3600)
            series = {f: [None] * size for f in keys}
            for d, v in got.items():
                i = round((dt.datetime.combine(d, dt.time(), TZ).astimezone(h.UTC) - t0).total_seconds() / 3600)
                for f in keys:
                    hours = v.get(f) or [0] * len(v['load'])
                    series[f][i:i + len(hours)] = hours
                days[d] = {f: sum(x) / len(x) for f, x in v.items()}
            (OUT / f'{month:%Y-%m}.json').write_text(json.dumps({'t0': f'{t0:%Y-%m-%dT%H:%MZ}', 'zones': {'GR': series}}, separators=(',', ':')))
        print(f'{month:%Y-%m}', len(got), 'days', flush=True)
        month = after
        time.sleep(1)
    h.save('GR', {**h.load('GR'), **days})
    return not days


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
