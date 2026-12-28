"""Places whose official sources publish only daily, monthly or quarterly figures (Africa and Asia, December 2026).

    python -X utf8 scripts/slow.py [--full] [SG KE ...]
    python -X utf8 scripts/slow.py --from folder [SG KE ...]     (take over results that the readers have already written)

The readers are in scripts/slow/, one file per region, each with READERS = {country code: function(old, full)}; what they gave last time is in scripts/slow/out.
Days go to public/data/history (average MW), months and quarters to public/data/monthly (MWh). Where only the split by fuel is quarterly, it is
in "quarters" beside the monthly totals. Needs pypdf, openpyxl, xlrd and pdftotext.
A country that is new also needs its place in public/data/coverage.json, with "step": "day", "month" or "quarter", and an outline (build-areas.py).
"""
import datetime as dt
import importlib.util
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
DATA = ROOT / 'public/data'
FUELS = {'nuclear', 'lignite', 'coal', 'gas', 'oil', 'thermal', 'biomass', 'hydro', 'pumped_storage', 'wind_onshore', 'wind_offshore', 'wind', 'solar', 'geothermal', 'storage', 'waste', 'oil_shale', 'renewable', 'other', 'total'}
KEPT = ROOT / 'scripts/slow/out'  # the readers' own results, which they build on the next day


def off():
    return set(re.findall(r"'(\w+)'", re.search(r'OFF = \[(.*?)\]', (ROOT / 'public/js/off.js').read_text(encoding='utf-8')).group(1)))


def path(c, step):
    return DATA / ('history' if step == 'day' else 'monthly') / f'{c}.json'


def before(c):
    """What the reader gave last time, with anything it wants to remember."""
    p = KEPT / f'{c}.json'
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else None


def count(first, step):
    """How many whole periods there can be until today."""
    now = dt.date.today()
    if step == 'day':
        return (now - dt.date.fromisoformat(first)).days + 1
    y = int(first[:4])
    return (now.year - y) * 12 + now.month - int(first[5:]) + 1 if step == 'month' else (now.year - y) * 4 + (now.month - 1) // 3 + 1 - int(first[-1]) + 1


def check(c, r):
    cols = [*r['series'].values(), *([r['load']] if r.get('load') else [])]
    n = {len(v) for v in cols}
    if r['step'] not in ('day', 'month', 'quarter') or len(n) != 1 or not n.pop():
        raise ValueError('series of different lengths, or none')
    if not re.fullmatch({'day': r'\d{4}-\d\d-\d\d', 'month': r'\d{4}-\d\d', 'quarter': r'\d{4}-Q[1-4]'}[r['step']], r['first']):
        raise ValueError(f"first is {r['first']}")
    if set(r['series']) - FUELS:
        raise ValueError(f"unknown fuels {set(r['series']) - FUELS}")
    if len(cols[0]) > count(r['first'], r['step']):
        raise ValueError('figures for the future')
    if any(x is not None and not (isinstance(x, (int, float)) and x >= 0) for v in cols for x in v):
        raise ValueError('a figure below zero or not a number')


def check_quarters(r):
    """The split by fuel that a source has per quarter only, beside its monthly totals: it must add up to them."""
    q = r['quarters']
    cols, y, k = [*q['series'].values()], int(q['first'][:4]), int(q['first'][-1])
    if r['step'] != 'month' or len({len(v) for v in cols}) != 1 or set(q['series']) - FUELS or len(cols[0]) > count(q['first'], 'quarter'):
        raise ValueError('the quarters are not in order')
    at = (y - int(r['first'][:4])) * 12 + 3 * k - 3 - int(r['first'][5:]) + 1
    for i in range(len(cols[0])):
        v = [s[i] for s in cols if s[i] is not None]
        m = [x for s in r['series'].values() for x in s[at + 3 * i:at + 3 * i + 3] if x is not None]
        if v and (min(v) < 0 or abs(sum(v) - sum(m)) > 0.01 * sum(m)):
            raise ValueError(f'quarter {i + 1} from {q["first"]}: fuels {sum(v):.0f}, months {sum(m):.0f} MWh')


def save(c, r, old):
    check(c, r)
    if r.get('quarters'):
        check_quarters(r)
    elif old and old.get('quarters'):
        raise ValueError('the split by quarter is gone')
    have = lambda f: sum(x is not None for v in [*f['series'].values(), f.get('load') or []] for x in v)
    if old and have(r) < 0.9 * have(old):
        raise ValueError(f'only {have(r)} figures where there were {have(old)}')
    neat = lambda v: [None if x is None else round(x, 1) if x < 1000 else round(x) for x in v]
    n = len(next(iter(r['series'].values()), r.get('load')))
    series = {k: neat(v) for k, v in r['series'].items() if any(v)}
    load = neat(r['load']) if r.get('load') else [None] * n
    out = {'first': r['first'], 'series': series, 'load': load}
    if r.get('quarters'):
        out['quarters'] = {'first': r['quarters']['first'], 'series': {k: neat(v) for k, v in r['quarters']['series'].items() if any(v)}}
    if c == 'KR':  # the load is already there, day by day (history.py): only the fuels are added
        old = json.loads(path(c, 'day').read_text(encoding='utf-8'))
        a, b = dt.date.fromisoformat(old['first']), dt.date.fromisoformat(r['first'])
        at = (b - a).days
        out = {**{k: old[k] for k in ('first', 'load')}, 'series': {k: [v[i - at] if 0 <= i - at < len(v) else None for i in range(len(old['load']))] for k, v in series.items()}}
    p = path(c, r['step'])
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps({**({} if r['step'] == 'day' else {'step': r['step']}), **out}, separators=(',', ':'))
    if not p.exists() or p.read_text(encoding='utf-8') != text:
        p.write_text(text, encoding='utf-8')
    KEPT.mkdir(parents=True, exist_ok=True)
    (KEPT / f'{c}.json').write_text(json.dumps(r, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(c, r['step'], r['first'], n, sorted(series), 'load' if any(load) else 'no load', flush=True)


def main(args):
    failed, folder, full = [], None, '--full' in args
    if '--from' in args:
        i = args.index('--from')
        folder = pathlib.Path(args[i + 1])
        args = args[:i] + args[i + 2:]
    only = [a for a in args if not a.startswith('-')]
    if folder:
        jobs = {p.stem: lambda old, full, p=p: json.loads(p.read_text(encoding='utf-8')) for p in sorted(folder.glob('??.json'))}
    else:
        jobs = {}
        for p in sorted((ROOT / 'scripts/slow').glob('*.py')):
            spec = importlib.util.spec_from_file_location(p.stem, p)
            m = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(m)
            jobs |= m.READERS
    for c, read in jobs.items():
        if (only and c not in only) or c in off() or (c == 'KR' and not full and not folder):  # Korea's file by fuel is a single one
            continue
        try:
            old = before(c)
            save(c, read(old, full or not old), old)
        except Exception as e:  # one source being down must not stop the others
            failed.append(c)
            print(c, 'failed:', repr(e)[:300], file=sys.stderr, flush=True)
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
