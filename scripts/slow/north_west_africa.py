"""Readers for Ghana, Tunisia, Senegal, Egypt and Burkina Faso.

python -X utf8 north_west_africa.py [--full] [GH TN SN EG BF]   -> out/GH.json etc.
Needs only the standard library, pypdf and openpyxl. Rules: SPEC.md.
Setting READER_CACHE to a folder keeps downloads there (for testing only).
"""
import calendar, datetime as dt, hashlib, html, io, itertools, json, os, re, statistics, sys, time, traceback
import unicodedata, urllib.error, urllib.parse, urllib.request
import logging
import openpyxl, pypdf

logging.getLogger('pypdf').setLevel(logging.ERROR)
UA = 'GridTrackr/0.1 (+https://gridtrackr.com)'
CACHE = os.environ.get('READER_CACHE')
HERE = os.path.dirname(os.path.abspath(__file__))
_last, REQUESTS = {}, [0]


def note(*a):
    print('   ', *a)


def fetch(url, timeout=120):
    """One request at a time per site, more than a second apart; one retry after a network error."""
    url = urllib.parse.quote(html.unescape(url), safe="%/:?=&,;+()!~*'@$#")
    f = CACHE and os.path.join(CACHE, hashlib.md5(url.encode()).hexdigest())
    if f and os.path.exists(f):
        return open(f, 'rb').read()
    host = urllib.parse.urlsplit(url).netloc
    for attempt in (0, 1):
        wait = _last.get(host, 0) + 1.1 - time.time()
        if wait > 0:
            time.sleep(wait)
        REQUESTS[0] += 1
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = r.read()
            break
        except urllib.error.HTTPError:
            raise                                   # a refusal is a refusal
        except OSError:
            if attempt:
                raise
        finally:
            _last[host] = time.time()
    if f:
        with open(f, 'wb') as h:
            h.write(data)
    return data


def page(url):
    return fetch(url).decode('utf8', 'replace')


def pdf(url):
    b = fetch(url)
    if b[:5].find(b'%PDF') < 0:
        raise ValueError('not a PDF: ' + url)
    return pypdf.PdfReader(io.BytesIO(b))


def links(text, base):
    out = []
    for a, b in re.findall(r'<a\b[^>]*?href="([^"]+)"[^>]*>(.*?)</a>', text, re.S):
        out.append((' '.join(html.unescape(re.sub('<[^>]+>', ' ', b)).split()), urllib.parse.urljoin(base, html.unescape(a))))
    return out


def plain(s):
    s = unicodedata.normalize('NFKD', s)
    return ''.join(c for c in s if not unicodedata.combining(c)).lower()


def words(pg):
    """Text of a page in the order in which the file draws it (keeps table rows together)."""
    out = []
    pg.extract_text(visitor_text=lambda t, cm, tm, fd, fs: out.append(t))
    return ' '.join(' '.join(out).split())


def items(pg):
    """(y, x, text) of every piece of text on a page."""
    out = []

    def v(t, cm, tm, fd, fs):
        if t.strip():
            out.append((tm[4] * cm[1] + tm[5] * cm[3] + cm[5], tm[4] * cm[0] + tm[5] * cm[2] + cm[4], t.strip()))
    pg.extract_text(visitor_text=v)
    return out


FR = {'janvier': 1, 'janv': 1, 'jan': 1, 'fevrier': 2, 'fevier': 2, 'fevr': 2, 'fev': 2, 'mars': 3, 'mar': 3, 'avril': 4,
      'avr': 4, 'mai': 5, 'mail': 5, 'juin': 6, 'juillet': 7, 'juil': 7, 'aout': 8, 'septembre': 9, 'sept': 9, 'sep': 9,
      'octobre': 10, 'oct': 10, 'novembre': 11, 'nov': 11, 'decembre': 12, 'dec': 12}
EN = {m.lower(): i for i, m in enumerate(calendar.month_name) if m}


def add(ym, n):
    k = ym[0] * 12 + ym[1] - 1 + n
    return k // 12, k % 12 + 1


def months(a, b):
    while a <= b:
        yield a
        a = add(a, 1)


def old_months(old):
    """The last result as {(year, month): {fuel or 'load': MWh}}"""
    out = {}
    if old:
        a = tuple(map(int, old['first'].split('-')))
        rows = dict(old['series'])
        if old.get('load'):
            rows['load'] = old['load']
        for k, v in rows.items():
            for i, x in enumerate(v):
                if x is not None:
                    out.setdefault(add(a, i), {})[k] = x
    return out


def suspicious(name, keys, vals):
    for i, v in enumerate(vals):
        near = [x for x in vals[max(0, i - 2):i] + vals[i + 1:i + 3] if x]
        if v and near and (v > 3 * statistics.median(near) or v * 3 < statistics.median(near)):
            note('suspicious', name, keys[i], v, 'neighbours', near)


def result(step, got, fuels, load_is, source, fmt):
    """got = {period: {fuel/'load': value}}; periods must be sortable; fmt gives the text of the first one."""
    if not got:
        raise ValueError('nothing read')
    a, b = min(got), max(got)
    if step == 'month':
        keys = list(months(a, b))
    else:
        keys = [a + dt.timedelta(d) for d in range((b - a).days + 1)]
    ser = {f: [got.get(k, {}).get(f) for k in keys] for f in fuels}
    ser = {f: v for f, v in ser.items() if any(x is not None for x in v)}
    load = [got.get(k, {}).get('load') for k in keys]
    if any(x is not None and x < 0 for v in list(ser.values()) + [load] for x in v):
        raise ValueError('negative figure')
    tot = [sum(x) if None not in x and x else None for x in zip(*ser.values())] if ser else []
    for n, v in (('generation', tot), ('load', load)):
        suspicious(n, [fmt(k) for k in keys], v)
    for f, v in ser.items() if len(ser) > 1 else ():          # single fuels only when they are more than a trifle
        suspicious(f, [fmt(k) for k in keys], [x if x is not None and t and x > .02 * t else None for x, t in zip(v, tot)])
    return {'step': step, 'first': fmt(a), 'unit': 'MW' if step == 'day' else 'MWh', 'series': ser,
            'load': load if any(x is not None for x in load) else None, 'load_is': load_is, 'source': source}


ym_text = '{0[0]}-{0[1]:02d}'.format

# ---------------------------------------------------------------- Ghana: daily, per plant
GH_URL = 'https://www.energycom.gov.gh/index.php/planning/weekly-wholesale-electricity-market-wem-statistics'
GH_FUEL = {'hydro': ['AKOSOMBO', 'KPONG', 'BUI'], 'solar': ['BUI SOLAR', 'VRA KALEO'],
           'thermal': ['SAPP', 'SEAP', 'TAPCO', 'TICO', 'TT1PP', 'TT2PP', 'CENIT', 'CENIT ANWOMASO', 'AMANDI', 'AKSA',
                       'AKSA ANWOMASO', 'KARPOWER', 'AMERI', 'KTPP', 'CENPOWER', 'BRIDGE POWER', 'GENSER'],
           'import': ['IMPORT']}
GH_PLANT = {p: f for f, v in GH_FUEL.items() for p in v}
MON3 = {m[:3].lower(): i for m, i in EN.items()}


def gh_dates(text):
    t = re.sub(r'\s', '', text)
    out = []
    for d, m, y in re.findall(r'(\d{1,2})-([A-Za-z]{3,9})-(\d{2})', t):
        if m[:3].lower() in MON3:
            out.append(dt.date(2000 + int(y), MON3[m[:3].lower()], int(d)))
    return out


def gh_head(text):
    """Dates of consecutive columns; one mistyped head is tolerated when all others agree."""
    tok = re.findall(r'(\d{1,2})-+([A-Za-z;]*?)-*(\d{2})(?!\d*;)', re.sub(r'\s', '', text))
    starts = []
    for i, (d, m, y) in enumerate(tok):
        try:
            starts.append(dt.date(2000 + int(y), MON3[m[:3].lower()], int(d)) - dt.timedelta(i))
        except (KeyError, ValueError):
            starts.append(None)
    good = [x for x in starts if x]
    if not good:
        return [], []
    a = statistics.mode(good)
    ok = len(tok) >= 5 and starts.count(a) >= len(tok) - 1
    return [a + dt.timedelta(i) for i in range(len(tok))] if ok else [], [int(d) for d, m, y in tok]


def gh_file(url, d0):
    """{date: {fuel: GWh, 'load': GWh}} of one weekly report"""
    texts = [words(p) for p in pdf(url).pages]
    out, bad, totals, off_days = {}, [], {}, []
    num = r'-?[\d,]*\.\d+|-?\d+'
    table = None
    for t in texts:
        for m in re.finditer(r'Power Plants?\s((?:(?!Power Plant).){20,260}?)(?:Total|Weekly)?\s*(?=AKOSOMBO\s+[\d.])', t, re.I):
            days, numbers = gh_head(m[1])
            table = (days, t[m.end():], numbers)
    peak = None
    for t in texts:
        m = re.search(r'System Peak Load \(MW\).{0,80}?Load Factor \(%\)(.*)', t)
        peak = m[1] if m else peak
    rows = re.findall(r'(\d{1,2} ?- ?[A-Za-z]{3,9} ?- ?\d{2})\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+(\d+\.\d+)', peak or '')
    other = gh_head(' '.join(r[0] for r in rows))[0] or [d for r in rows for d in gh_dates(r[0])]
    if len(other) != len(rows):
        rows, other = [], []
    if table:
        days, body, numbers = table
        fits = lambda v: bool(v) and dt.timedelta(0) <= v[0] - d0 < dt.timedelta(5)
        if fits(other) and not fits(days) and numbers == [d.day for d in other]:
            days = other                            # month or year mistyped in one table, right in the other
        first = re.match(r'AKOSOMBO((?:\s+(?:%s))+)' % num, body, re.I)
        n = len(first[1].split()) - 1
        if len(days) != n or any(b - a != dt.timedelta(1) for a, b in zip(days, days[1:])):
            bad.append(f'dates {days[:1]}..{days[-1:]} do not fit {n} columns')
        else:
            row = re.compile(r'\s*([A-Za-z][A-Za-z0-9 ]*?)((?:\s+(?:%s)){%d})(?=\s|$)' % (num, n + 1))
            pos, sums, seen, total, off = 0, [dict() for _ in days], set(), None, 0
            rows_by = {}
            while total is None:
                m = row.match(body, pos)
                if not m:
                    raise ValueError('table layout changed: ' + body[pos:pos + 80])
                pos, name = m.end(), ' '.join(m[1].upper().split())
                v = [float(x.replace(',', '')) for x in m[2].split()]
                if name == 'TOTAL':
                    total = v
                    break
                if name not in GH_PLANT or name in seen:
                    raise ValueError('unknown or repeated plant: ' + name)
                seen.add(name)
                rows_by[name] = v
                off += abs(sum(v[:-1]) - v[-1]) > 0.02 + 0.006 * n
                for i in range(n):
                    s = sums[i]
                    s[GH_PLANT[name]] = s.get(GH_PLANT[name], 0) + v[i]
            if not {'AKOSOMBO', 'KPONG', 'BUI', 'IMPORT'} <= seen or len(seen) < 18:
                raise ValueError('plants missing in the table')
            if off:                                 # the printed weekly column is not used, the daily totals are checked
                bad.append(f'weekly column wrong for {off} plants, daily figures kept')
            for i, d in enumerate(days):
                s, trio = sums[i], [rows_by[p][i] for p in ('BUI', 'BUI SOLAR', 'VRA KALEO') if p in rows_by]
                if any(x == y > .5 for x, y in itertools.combinations(trio, 2)):
                    bad.append(f'{d}: Bui hydro figure printed again as solar, left out')     # wrong plants, and a wrong total
                elif abs(sum(s.values()) - total[i]) > 0.01 * total[i] or not total[i]:
                    bad.append(f'{d}: plants {sum(s.values()):.2f}, printed total {total[i]}')
                else:
                    s.pop('import')
                    out[d], totals[d] = s, total[i]
    else:
        bad.append('no plant table in the text')
    if not rows:
        bad.append('no peak and supply table in the text')
    for d, (_, sp, gp, gwh, lf) in zip(other, rows):
        sp, gwh, lf = (float(x.replace(',', '')) for x in (sp, gwh, lf))
        if abs(gwh * 1000 / 24 / sp * 100 - lf) > 1:          # supply, peak and load factor must agree
            bad.append(f'{d}: supply {gwh} GWh does not fit peak {sp} MW and load factor {lf}%')
        else:
            out.setdefault(d, {})['load'] = gwh
            if d in totals and abs(totals[d] - gwh) > .1 * gwh:
                bad.append(f'{d}: plants and import {totals[d]} GWh, but supply {gwh} GWh; day left out')
                del out[d]
            elif d in totals and abs(totals[d] - gwh) > .03 * gwh:
                off_days.append(totals[d] - gwh)
    if off_days:
        bad.append(f'plants and import differ from supply by {statistics.mean(off_days):+.1f} GWh on {len(off_days)} days')
    return out, bad


def gh(old, full):
    p = page(GH_URL)
    years = {int(y): u for u, y in re.findall(r'href="([^"]*/category/\d+-(20\d\d))"', p)}
    if not years:
        raise ValueError('no list of years found')
    newest = max(years)
    files = {}
    for y in sorted(years, reverse=True):
        if y < 2024 or (not full and y < newest and len(files) >= 3):
            continue
        for start in range(0, 200, 20):
            u = urllib.parse.urljoin(GH_URL, years[y]) + (f'?start={start}' if start else '')
            new = 0
            for t, a in links(page(u), u):
                m = re.search(r'download=(\d+)', a)
                w = re.search(r'(?i)(%s)[a-z]*\W+(20\d\d)?.*?week\W*(\d)' % '|'.join(MON3), t)
                if m and w and int(m[1]) not in files:
                    files[int(m[1])] = (dt.date(y, MON3[w[1].lower()], 1 + 7 * (int(w[3]) - 1)), a, t)
                    new += 1
            if not new:
                break
    got = {}
    if old:
        a = dt.date.fromisoformat(old['first'])
        rows = dict(old['series'], **({'load': old['load']} if old['load'] else {}))
        for k, v in rows.items():
            for i, x in enumerate(v):
                if x is not None:
                    got.setdefault(a + dt.timedelta(i), {})[k] = x
    todo = sorted(files.values())
    if not full:
        end = todo[-1][0]
        todo = [f for i, f in enumerate(todo) if i >= len(todo) - 3 or (end - f[0] < dt.timedelta(70) and f[0] not in got)]
    fails, own, spare = 0, set(), {}
    for d0, u, t in todo:
        try:
            new, bad = gh_file(u, d0)
        except Exception as e:
            new, bad = {}, [f'not read: {e}']
            fails += 1
        # some reports repeat the table of another week: its days are used only when their own report lacks them
        away = [d for d in sorted(new) if not dt.timedelta(0) <= d - d0 < dt.timedelta(11)]
        if away:
            bad.append(f'holds a table of {away[0]} to {away[-1]}')
        for b in bad:
            note(t, '|', b)
        for d, s in new.items():
            v = {k: round(x * 1000 / 24, 1) for k, x in s.items()}
            if d in away:
                spare[d] = {**spare.get(d, {}), **v}
            else:
                got[d] = {**got.get(d, {}), **v}
    for d, v in spare.items():
        if d in got or min(got, default=d) < d < max(got, default=d):
            for k in v:
                if k not in got.get(d, {}):
                    got.setdefault(d, {})[k] = v[k]
    if todo and fails == len(todo):
        raise ValueError('no report could be read, layout changed?')
    for k in [k for k in got if k.year < 2024]:
        del got[k]
    return result('day', got, ['thermal', 'hydro', 'solar'],
                  'electricity supplied to the whole system that day as a daily average, exports to neighbouring countries included',
                  {'name': 'Energy Commission of Ghana, Electricity Market Oversight Panel', 'url': GH_URL,
                   'licence': 'not stated', 'terms': None,
                   'caveat': 'Published about three months late; fuels are grouped by us from the plant names; the source leaves the Genser gas plants (about 165 MW) out of its table in 2024, June to October 2025 and December 2025.'},
                  dt.date.isoformat)


# ---------------------------------------------------------------- Tunisia: year-to-date sums by source
TN_URL = 'https://www.energiemines.gov.tn/fr/tc/publications/'
TN_ROWS = [('steg', r'STEG\b'), ('oil', r'FUEL ?\+ ?GASOIL'), ('gas', r'GAZ NATUREL'), ('hydro', r'HYDRAULIQUE'),
           ('wind', r'EOLIENNE'), ('solar', r'SOLAIRE'), ('ippgas', r'IPP ?\( ?GAZ NATUREL ?\)'), ('ippsol', r'IPP Solaire'),
           ('auto', r'AUTOPRODUCTEURS Solaire'), ('tiers', r'ACHAT TIERS'), ('nat', r'PRODUCTION +NATIONALE'),
           ('avail', r'Disponible +pour march. local'), ('exch', r'Echanges'), ('imp', r'Achat Sonelgaz[^\d]*'), ('exp', r'Ventes[^\d]*')]


def tn_splits(text, n=4):
    """All ways to read the start of a row as n numbers ('12 702 16 630' may be 2, 3 or 4 numbers)."""
    tok = []
    for t in text.split():
        if not re.fullmatch(r'-?\d+(,\d+)?|_', t):
            break
        tok.append('0' if t == '_' else t)
    out = set()

    def go(i, acc):
        if len(acc) == n:
            if i == len(tok):
                out.add(tuple(acc))
            return
        if i < len(tok):
            go(i + 1, acc + [float(tok[i].replace(',', '.'))])
            if i + 1 < len(tok) and re.fullmatch(r'-?[1-9]\d{0,2}', tok[i]) and re.fullmatch(r'\d{3}(,\d+)?', tok[i + 1]):
                go(i + 2, acc + [float((tok[i] + tok[i + 1]).replace(',', '.'))])
    go(0, [])
    raw = text.split()[:len(tok)]
    while not out and len(tok) > n and raw[-1] == '_':          # an empty growth column, not a value
        tok.pop()
        raw.pop()
        go(0, [])
    return sorted(out)


def tn_file(url, ym):
    """Two dictionaries with sums since January: of the year before and of the year of the report."""
    pages = pdf(url).pages
    for n in sorted(range(len(pages)), key=lambda n: (n < 24, n)):          # the table stands near page 30
        t = pages[n].extract_text() or ''
        if re.search(r'^ *STEG +\d', t, re.M) and re.search(r'^ *PRODUCTION +NATIONALE[^\n]*\d', t, re.M):
            break
    else:
        raise ValueError('no page with the generation table')
    if not re.search(r'Unit. *: *GWh', t):
        raise ValueError('unit GWh not found')
    if not re.search(rf'\b{ym[0] - 1} +{ym[0]} +Var', t):
        raise ValueError('years in the table head do not fit')
    if not any(FR.get(w) == ym[1] for w in re.findall(r'[a-z]+', plain(t))):
        raise ValueError('month not named beside the table')
    rows = {}
    for line in t.split('\n'):
        line = ' '.join(re.sub(r'\( ?[\d*] ?\)', ' ', line).split())
        for k, r in TN_ROWS:
            m = re.match(r, line, re.I if k != 'solar' else 0)
            if m and k not in rows:
                s = tn_splits(line[m.end():])
                if s:
                    rows[k] = s
                break
    need = {'steg', 'oil', 'gas', 'hydro', 'wind', 'solar', 'tiers', 'nat'} - set(rows)
    if need:
        raise ValueError('rows not readable: ' + ', '.join(sorted(need)))
    res = []
    for c in (2, 3):
        val = {k: sorted({s[c] for s in v}) for k, v in rows.items() if k not in ('avail', 'exch', 'imp', 'exp')}
        ok = []
        keys = list(val)
        if len(list(itertools.islice(itertools.product(*val.values()), 5001))) > 5000:
            raise ValueError('too many ways to read the table')
        for combo in itertools.product(*val.values()):
            v = dict(zip(keys, combo))
            a = sum(v[k] for k in ('oil', 'gas', 'hydro', 'wind', 'solar'))
            b = v['steg'] + sum(v.get(k, 0) for k in ('ippgas', 'ippsol', 'tiers'))
            if abs(a - v['steg']) > max(3, .004 * v['steg']):
                continue
            if v.get('auto') and abs(b - v['nat']) <= 3:            # shown, but not part of the national total
                ok.append({k: x for k, x in v.items() if k != 'auto'})
            elif abs(b + v.get('auto', 0) - v['nat']) <= max(3, .004 * v['nat']):
                ok.append(v)
        if len(ok) != 1:
            res.append(None)
            note(ym_text(ym), 'column', 'year before' if c == 2 else 'this year', f'{len(ok)} readings add up, left out')
            continue
        v = ok[0]
        o = {'gas': v['gas'] + v.get('ippgas', 0), 'oil': v['oil'], 'hydro': v['hydro'], 'wind': v['wind'],
             'solar': v['solar'] + v.get('ippsol', 0) + v.get('auto', 0), 'other': v['tiers'], '_nat': v['nat'], '_auto': 'auto' in v}
        av = {s[c] for s in rows.get('avail', [])}
        av = [x for x in av if .8 * v['nat'] < x < 1.5 * v['nat']]
        # available to the market = production + exchanges + imports - sales abroad
        parts = [{s[c] for s in rows.get(k, [])} for k in ('exch', 'imp', 'exp')]
        if av and all(parts):
            av = [x for x in av if any(abs(v['nat'] + e + i - s - x) <= 4 for e, i, s in itertools.product(*parts))]
            if not av:
                note(ym_text(ym), 'year before:' if c == 2 else 'this year:', 'electricity available does not equal production plus trade, not used')
        if len(av) == 1:
            o['load'] = av[0]
        res.append(o)
    return res


TN_FUELS = ['gas', 'oil', 'hydro', 'wind', 'solar', 'other']


def tn(old, full):
    files = {}
    for t, u in links(page(TN_URL), TN_URL):
        m = re.search(r'conjoncture energetique.*?(?:([a-z]+) )?(20\d\d)$', plain(t).strip())
        if not m or 'fileadmin' not in u:
            continue
        mon = FR.get(m[1] or '', 12 if (m[1] or 'fin') in ('fin', 'energetique') else None)
        if mon and (int(m[2]), mon) not in files and int(m[2]) >= 2019:
            files[int(m[2]), mon] = 'https://www.energiemines.gov.tn/' + u[u.index('fileadmin'):]
    if len(files) < 60:
        raise ValueError(f'only {len(files)} reports on the list')
    got = old_months(old)
    todo = sorted(files) if full else sorted(files)[-3:]
    every = {}                                      # all of them, for the load and the comparison
    ytd = {}                                        # (year, month, vintage) -> sums since January
    for ym in todo:
        try:
            before, now = tn_file(files[ym], ym)
        except Exception as e:
            note(ym_text(ym), 'report not used:', e)
            continue
        for y, v in ((ym[0] - 1, before), (ym[0], now)):
            if v:
                every[y, ym[1], ym[0]] = v
            # self-producers' solar is counted from 2023 on; older versions of those months lack it
            if v and not (y >= 2023 and not v['_auto']):
                ytd[y, ym[1], ym[0]] = v
    if not ytd:
        raise ValueError('no report could be read, layout changed?')
    for y, m in sorted({k[:2] for k in every}):
        for vint in (y + 1, y):                     # the later report has the corrected figures
            a, b = ytd.get((y, m, vint)), ytd.get((y, m - 1, vint)) if m > 1 else {}
            if a is None or b is None:
                continue
            o = {}
            for f in TN_FUELS + ['_nat']:
                d = a[f] - b.get(f, 0)
                o[f] = 0.0 if -1 <= d < 0 else round(d, 3)      # sums are printed in whole GWh
            if min(o.values()) < 0:
                note(ym_text((y, m)), 'a sum since January goes down, left out:', {k: v for k, v in o.items() if v < 0})
                got.pop((y, m), None)
            elif abs(sum(o[f] for f in TN_FUELS) - o['_nat']) > max(4, .01 * o['_nat']):
                note(ym_text((y, m)), 'fuels', round(sum(o[f] for f in TN_FUELS), 1), 'national total', o['_nat'], 'left out')
                got.pop((y, m), None)
            else:
                o.pop('_nat')
                got[y, m] = {**{k: round(v * 1000, 1) for k, v in o.items()},
                             **{k: v for k, v in got.get((y, m), {}).items() if k == 'load'}}
            break
        # month by month from the later report and from the report of the year itself; both must tell the same
        for key in ('load', '_nat'):
            d = []
            for vint in (y + 1, y):
                a, b = every.get((y, m, vint), {}).get(key), every.get((y, m - 1, vint), {}).get(key) if m > 1 else 0
                if a is not None and b is not None:
                    d.append(a - b)
            if d and (min(d) <= 0 or max(d) > 1.05 * min(d)):
                note(ym_text((y, m)), 'load' if key == 'load' else 'generation', 'differs between reports, left out:', [round(x) for x in d], 'GWh')
                for f in ['load'] if key == 'load' else TN_FUELS:
                    got.get((y, m), {}).pop(f, None)
            elif d and key == 'load':
                got.setdefault((y, m), {})['load'] = round(d[0] * 1000, 1)
    for k, was in old_months(old).items():          # a jump against the last result is more often a misprint than a correction
        for keys, name in ((['load'], 'load'), (TN_FUELS, 'generation')):
            x, z = sum(was.get(f, 0) for f in keys), sum(got.get(k, {}).get(f, 0) for f in keys)
            if x and abs(x - z) > .05 * x:
                note(ym_text(k), name, 'was', round(x), 'now', round(z), 'MWh: last result kept')
                got.setdefault(k, {}).update({f: was[f] for f in keys if f in was})
    return result('month', got, TN_FUELS,
                  'electricity available to the Tunisian market: national production plus imports minus exports, losses included',
                  {'name': 'Tunisian Ministry of Energy, National Observatory of Energy and Mines', 'url': TN_URL,
                   'licence': 'not stated', 'terms': None,
                   'caveat': 'Months are the difference between two sums since January printed in whole GWh; solar made by self-producers is counted only from 2023; "other" is power bought from third parties.'},
                  ym_text)


# ---------------------------------------------------------------- Senegal: total generation and sales
SN_BUL = 'https://www.ansd.sn/Indicateur/bulletin-mensuel-des-statistiques-economiques-et-financieres'
SN_REP = 'https://www.ansd.sn/Indicateur/reperes-statistiques'


def sn_list(base, full):
    out = {}
    for i in range(25):
        n = 0
        for t, u in links(page(base + f'?page=0%2C%2C%2C{i}'), base):
            m = re.search(r'([a-z]+)[ .,_]+(20\d\d)', plain(t))
            if u.lower().endswith('.pdf') and m and m[1] in FR:
                n += 1
                out.setdefault((int(m[2]), FR[m[1]]), u)
        if not n or not full:
            break
    if len(out) < 5:
        raise ValueError('list of issues not readable: ' + base)
    return out


def sn_head(text, ym):
    """The month columns must be: same month a year ago, then the last four (some years: three) months."""
    t = re.sub(r'\s', '', plain(text))
    for n in (4, 3):
        want = [add(ym, -12)] + [add(ym, i) for i in range(1 - n, 1)]
        pat = ''
        for i, (y, m) in enumerate(want):
            name = '|'.join(w for w in sorted(FR, key=len, reverse=True) if FR[w] == m)
            pat += r'(?:%s)\.?-?(?:(?:20)?%02d)%s' % (name, y % 100, '' if i in (0, n) else '?')
        if re.search(pat, t):
            return want
    return None


def grouped(tok, n):
    """Ways to read n numbers of at least 1 000 from tokens split at odd places: '13 17 3 15 081' -> 13173, 15081"""
    out, decimals = [], sum(',' in t for t in tok) >= n        # with decimals, every number ends at its comma

    def go(i, acc):
        if len(acc) == n:
            out.append(tuple(acc))
            return
        for j in range(i + 1, min(i + 6, len(tok)) + 1):
            s = ' '.join(tok[i:j])
            d = re.sub(r'\s', '', s)
            if ',' in ''.join(tok[i:j - 1]):
                break
            if len(re.sub(r',.*', '', d)) > 6:
                break
            if decimals and ',' not in d:
                continue
            if d == '0' or re.fullmatch(r'\d{3,6}(,\d+)?', d) and not re.match(r'0\d', d):
                go(j, acc + [float(d.replace(',', '.'))])
    go(0, [])
    return out


SN_PAGE = [28]                                      # where the table stood in the issue read last


def sn_sales(text, ym, why):
    """Sales in the country = low + medium + high voltage; with exports they must equal the printed sales."""
    want = sn_head(re.split('chiff ?re', re.split('ventes d.? ?electricite', text)[-1])[0], ym)
    m = re.search(r"ventes(?: ?d.? ?energie)? *(?:\( *mwh *\))? *mwh(.*?)b ?asse +tension(.*?)m ?oyenne +tension(.*?)"
                  r"h ?aute +tension(.*?)(?:e ?xportations? *(?:mwh)?(.*?))?chiff ?re", text)
    if not want or not m:
        why.append('sales table: ' + ('rows' if want else 'month heads') + ' not found')
        return {}
    n, cand = len(want), []
    for i, g in enumerate(m.groups()):
        if g is None:
            cand.append([(0,) * n])
            continue
        g = g.replace('mwh', ' ')
        if i == 4:
            g = re.sub(r'-(?=\s)', '0', g)          # no exports that month
        tok = list(itertools.takewhile(lambda k: k != '-', re.findall(r'[\d,]+|-', g)))
        c = grouped(tok, n)
        cand.append([v for v in c if i == 4 or min(v) > 5000 and max(v) < 4 * min(v)])
    cells, ok = {}, set()
    for v in cand[0]:
        cells.setdefault(round(v[0] / 100), []).append(v)
    if len(cand[1]) * len(cand[2]) * len(cand[3]) * len(cand[4]) > 200000:
        why.append('sales table: too many ways to read it')
        return {}
    for b, c, d, e in itertools.product(*cand[1:]):
        k = round((b[0] + c[0] + d[0] + e[0]) / 100)
        for v in cells.get(k - 1, []) + cells.get(k, []) + cells.get(k + 1, []):
            if all(abs(w + x + y + z - t) <= max(3, .0005 * t) for w, x, y, z, t in zip(b, c, d, e, v)):
                ok.add(tuple(x + y + z for x, y, z in zip(b, c, d)))
    if len(ok) != 1:
        why.append(f'sales table: {len(ok)} readings add up')
        return {}
    return dict(zip(want, ok.pop()))


def sn_bulletin(url, ym):
    """({month: MWh sold in the country}, {month: MWh generated}, remarks)"""
    sales, gen, why = {}, {}, []
    pages = pdf(url).pages
    for i in sorted(range(10, min(65, len(pages))), key=lambda i: (abs(i - SN_PAGE[0]), i)):
        p = pages[i]
        t = plain(p.extract_text() or '')
        flat = re.sub(r"[\s’'`´]", '', t)
        if 'lectricite' not in flat or 'mwh' not in flat:
            continue
        if not sales and 'ventesdelectricite' in flat:
            sales = sn_sales(' '.join(t.split()), ym, why)
            if not sales:                           # put the pieces in reading order by their place on the page
                rows = {}
                for y, x, s in items(p):
                    rows.setdefault(round(y / 4), []).append((x, s))
                sales = sn_sales(' '.join(plain(' '.join(s for q in sorted(rows, reverse=True) for x, s in sorted(rows[q]))).split()), ym, why)
            SN_PAGE[0] = i
        line = ' '.join(t.split())
        m = re.search(r'electricite +(?:milliers +(?:de +)?mwh|\( ?000 ?\) *mwh|\( ?000 *mwh ?\))((?: +\d{2,3} ?, ?\d){4,})', line)
        if m and not gen:
            want = sn_head(line[:m.start()], ym)
            v = [float(x.replace(' ', '').replace(',', '.')) for x in re.findall(r'\d{2,3} ?, ?\d', m[1])]
            if want and len(v) >= len(want):
                gen = {k: round(x * 1000) for k, x in zip(want, v)}
            else:
                why.append('production table: month heads not readable')
        if sales and (gen or ym > (2019, 6)):
            break
    return sales, gen, why


def sn_report(url, ym):
    """{month: MWh generated} from the table 'production brute d'electricite (en MWh)'; {} when the issue has only a chart"""
    for p in pdf(url).pages[2:8]:
        t = plain(' '.join((p.extract_text() or '').split()))
        i = t.find("electricite (en mwh)")
        m = re.search(r'production brute totale(.*?)dont senelec(.*?)dont (?:achats|autres)(.*)', t[i:]) if i >= 0 else None
        if not m:
            continue
        want = sn_head(t[i:i + m.start()], ym)
        c = []
        for g in m.groups():
            tok = list(itertools.takewhile(lambda k: k != '-', re.findall(r'[\d,]+|-', g)))
            c.append([v for v in grouped(tok, 5) if min(v) > 20000])
        ok = {a for a in c[0] for b, d in itertools.product(c[1], c[2]) if all(abs(x - y - z) < 3 for x, y, z in zip(a, b, d))}
        if not want or len(want) != 5 or len(ok) != 1:
            raise ValueError(f'production table not readable ({len(ok)} readings add up)')
        return dict(zip(want, ok.pop()))
    return {}


def sn_choose(kind, read):
    """One value per month out of all issues. An issue whose column disagrees with most others is not used at all."""
    tol, out, bad = {'load': .05, 'total': .10}[kind], {}, set()
    if kind == 'load':
        # some issues print last year's figure again as this year's: such a copy (the same to the MWh) is not a reading
        every = {}
        for v in read.values():
            for k, x in v.items():
                every.setdefault(k, set()).add(round(x))
        read = {i: {k: x for k, x in v.items() if not any(abs(x - q) <= 1 for q in every.get(add(k, -12), ()))} for i, v in read.items()}
    for turn in (0, 1):
        by = {}
        for issue in sorted(read):
            for k, v in read[issue].items():
                if (issue, kind) not in bad:
                    by.setdefault(k, []).append((issue, v))
        out, unsure, new = {}, [], set()
        for k, r in by.items():
            groups = [[q for q in r if abs(q[1] - v) <= tol * v] for _, v in r]
            best = max(groups, key=len)
            if len(best) * 2 > len(r) or len(r) == 1:
                out[k] = best[-1][1]                # the newest issue of the majority
                new |= {(i, kind) for i, v in r if abs(v - out[k]) > tol * out[k]}
            else:
                unsure.append(k)
        if not new:
            break
        bad |= new
    return out, sorted(unsure), sorted(i for i, _ in bad)


def sn(old, full):
    got = old_months(old)
    read = {'load': {}, 'total': {}}                 # issue -> {month: value}
    done = set()
    bul, rep = sn_list(SN_BUL, full), sn_list(SN_REP, full)

    def bulletin(k):
        if k in done or k not in bul:
            return
        done.add(k)
        try:
            s, g, why = sn_bulletin(bul[k], k)
        except Exception as e:
            s, g, why = {}, {}, [str(e)]
        if not s:
            note('bulletin', ym_text(k), 'no sales read |', ' | '.join(why))
        if s:
            read['load'][k] = s
        if g:
            read['total'][k] = g

    if full:
        for k in sorted(bul):
            if k[1] % 3 == 0 or k == max(bul):
                bulletin(k)
        for turn in range(4):                       # fill holes and settle contradictions with the issues between
            before = len(done)
            for kind in read:
                val, unsure, bad = sn_choose(kind, read[kind])
                last = max(bul) if kind == 'load' else (2019, 3)
                for k in months(min(bul), last):
                    if k in unsure or k not in val:
                        for j in (0, 1, 2, 3):
                            if add(k, j) not in done and add(k, j) in bul:
                                bulletin(add(k, j))
                                if k not in unsure:
                                    break
            if len(done) == before:
                break
    else:
        for k in sorted(bul)[-2:]:
            bulletin(k)
    empty = 0
    for n, k in enumerate(sorted(rep, reverse=True)):
        if (not full and n >= 2) or empty >= 2:
            break
        try:
            v = sn_report(rep[k], k)
            empty = 0 if v else empty + 1
        except Exception as e:
            v = {}
            note('report', ym_text(k), 'not used:', e)
        if v:
            read['total'][k[0], k[1], 'r'] = v
    if not read['load'] or not read['total']:
        raise ValueError('sales or production not found in any issue, layout changed?')
    for kind in read:
        if got:                                     # the last result counts as one more issue
            read[kind][0, 0] = {k: v[kind] for k, v in got.items() if kind in v}
        val, unsure, bad = sn_choose(kind, read[kind])
        for i in bad:
            note(kind, 'column of issue', ym_text(i), 'contradicts other issues, not used')
        for k in unsure:
            note(kind, ym_text(k), 'issues contradict each other,', 'last result kept' if kind in got.get(k, {}) else 'left out', [(ym_text(i), v[k]) for i, v in read[kind].items() if k in v])
        for k, v in val.items():
            was = got.get(k, {}).get(kind)
            if was and abs(v - was) > .05 * was:
                note(kind, ym_text(k), 'was', was, 'now', v)
            got.setdefault(k, {})[kind] = round(v, 1)
    for k, v in sorted(got.items()):
        if v.get('total') and v.get('load') and not 1 < v['total'] / v['load'] < 1.6:
            note(ym_text(k), 'generation', v['total'], 'does not fit sales', v['load'])
    return result('month', got, ['total'], 'electricity sold in the country, exports and losses not included',
                  {'name': 'ANSD (statistics office of Senegal), figures from Senelec', 'url': SN_BUL,
                   'licence': 'ANSD open data licence, commercial use allowed with source mention; data of third parties excluded',
                   'terms': 'https://www.ansd.sn/mentions-legales-et-conditions-dutilisation',
                   'caveat': 'Load is electricity sold, without losses and exports. Generation includes what Senelec buys from other producers; the source printed no monthly table of it from 2019 to 2024.'},
                  ym_text)


# ---------------------------------------------------------------- Egypt: monthly totals in TWh with one decimal
EG_URL = 'https://eip.gov.eg/IDSC/publication/PublicationDetailsList.aspx'
EG_ISSUES = [4968, 5269, 5434, 5703, 5945, 6168]     # older issues, 13 months each
EG_TITLE = 'المعلوماتية نشرة'


def eg_issue(i):
    p = page(f'https://eip.gov.eg/IDSC/publication/View.aspx?ID={i}')
    if EG_TITLE not in p:
        raise ValueError(f'issue {i} is another publication')
    u = re.search(r'href="(/IDSC/Upload/Publication/FullFile_A/[^"]*)"', p)
    for pg in pdf('https://eip.gov.eg' + u[1]).pages[10:]:
        if not re.search(r'enerated +Electricity +in', pg.extract_text() or ''):
            continue
        it = items(pg)
        h = [(y, re.search(r'Electricity in (\w+) +(\d{4}) +compared to +(\w+) +(\d{4})', s)) for y, x, s in it if 'enerated Electricity in' in s]
        h = [(y, m) for y, m in h if m]
        low = [y for y, x, s in it if re.match(r'Generated Electricity', s)]
        if len(h) != 1 or not low:
            raise ValueError('chart head not found')
        end, start = (int(h[0][1][2]), EN[h[0][1][1].lower()]), (int(h[0][1][4]), EN[h[0][1][3].lower()])
        if add(start, 12) != end:
            raise ValueError('chart does not cover 13 months')
        pts = []
        for y, x, s in it:
            if low[0] < y < h[0][0] and re.fullmatch(r'\d\d?\.\d(\s+\d\d?\.\d)*', s):
                pts += [(y, x + j * 1e-3, float(v)) for j, v in enumerate(s.split())]
        ys = sorted({p[0] for p in pts})
        gap, cut = max((b - a, (a + b) / 2) for a, b in zip(ys, ys[1:]))
        up = [v for y, x, v in sorted(pts, key=lambda q: q[1]) if y > cut]
        dn = [v for y, x, v in sorted(pts, key=lambda q: q[1]) if y < cut]
        if len(up) != 13 or len(dn) != 13 or not all(5 < u < g < 60 for u, g in zip(up, dn)):
            raise ValueError(f'chart not readable: {up} {dn}')
        ks = [add(start, j) for j in range(13)]
        return {k: {'total': round(g * 1e6), 'load': round(u * 1e6)} for k, u, g in zip(ks, up, dn)}
    raise ValueError('electricity chart not found')


def eg(old, full):
    p = page(EG_URL)
    ids = sorted({int(i) for i, t in re.findall(r'ID=(\d+)"[^>]*>([^<]+)</a>', p) if EG_TITLE in t} |
                 {int(i) for t, i in re.findall(r'title="([^"]+)"[^>]*href="[^"]*ID=(\d+)"', p) if EG_TITLE in t})
    got = old_months(old)
    if not ids and not got:
        raise ValueError('no issue on the first page of the list')
    if not ids:
        note('no new issue on the first page of the list')
    for i in (EG_ISSUES if full else []) + ids:
        try:
            new = eg_issue(i)
        except Exception as e:
            note('issue', i, 'not used:', e)
            continue
        diff = [ym_text(k) for k in new if k in got and got[k] != new[k]]
        if len(diff) > 4:
            note('issue', i, 'differs from the one before in', *diff)
        elif diff:
            note('issue', i, 'corrects', *diff)
        got.update(new)
    return result('month', got, ['total'], 'electricity used in the country, losses not included',
                  {'name': 'CAPMAS, monthly statistical bulletin; figures from the Ministry of Electricity', 'url': EG_URL,
                   'licence': 'not stated', 'terms': None,
                   'caveat': 'Read from a chart with one decimal in TWh (the bulletin prints the unit as GWh or MWh, which cannot be right); about three months late.'},
                  ym_text)


# ---------------------------------------------------------------- Burkina Faso: sales only
BF_URL = 'https://www.insd.bf/fr/bulletin-de-conjoncture-'


def bf(old, full):
    u = [a for t, a in links(page(BF_URL), BF_URL) if a.lower().endswith('.xlsx')]
    if not u:
        raise ValueError('no Excel file on the page')
    wb = openpyxl.load_workbook(io.BytesIO(fetch(u[0])), read_only=True, data_only=True)
    rows = list(wb['Base_Mensuelle'].iter_rows(values_only=True))
    # the block is found by its heads, not by its place: Date | total | low voltage | medium voltage
    at = [(i, j) for i, r in enumerate(rows) for j, c in enumerate(r)
          if isinstance(c, str) and c.startswith('Consommation en 1000MWh') and j and r[j - 1] == 'Date'
          and 'basse tension' in str(r[j + 1]) and 'moyenne tension' in str(r[j + 2])]
    if len(at) != 1:
        raise ValueError(f'{len(at)} monthly electricity blocks found')
    i, j = at[0]
    raw, want = {}, (2000, 1)
    for r in rows[i + 1:]:
        d = r[j - 1]
        if not isinstance(d, dt.datetime) or d.year > dt.date.today().year:
            break
        if (d.year, d.month) != want:
            raise ValueError(f'month {ym_text(want)} missing')
        if all(isinstance(x, (int, float)) for x in r[j:j + 3]):
            raw[want] = r[j:j + 3]
        want = add(want, 1)
    keys, bad = sorted(raw), set()
    for n, k in enumerate(keys):
        t, low, med = raw[k]
        if min(t, low, med) <= 0:                   # a negative part takes back an earlier overcount
            bad |= {k, add(k, -1)}
            note(ym_text(k), 'negative part, this month and the one before left out', [round(x, 1) for x in raw[k]])
        elif t < (low + med) * .995:
            bad.add(k)
            note(ym_text(k), 'total below its parts, left out', [round(x, 1) for x in raw[k]])
        near = [raw[q] for q in keys[max(0, n - 6):n + 7] if q != k]
        for part, name in ((1, 'low voltage'), (2, 'medium voltage')):
            m = statistics.median(x[part] for x in near)
            if raw[k][part] > 3 * m:
                bad.add(k)
                note(ym_text(k), name, round(raw[k][part], 1), 'against about', round(m, 1), 'in the months around it, left out')
    got = old_months(old)
    for k in keys:
        if k in bad:
            got.pop(k, None)
        else:
            got[k] = {'load': round(raw[k][0] * 1000, 1)}       # printed in 1000 MWh
    return result('month', got, [], 'electricity sold by SONABEL, losses not included',
                  {'name': 'INSD (statistics office of Burkina Faso), figures from SONABEL', 'url': BF_URL,
                   'licence': 'INSD open data licence, commercial use allowed with source mention; data of third parties excluded',
                   'terms': 'https://www.insd.bf/fr/licence-data-insd',
                   'caveat': 'Sales only, published more than a year late.'},
                  ym_text)


READERS = {'GH': gh, 'TN': tn, 'SN': sn, 'EG': eg, 'BF': bf}


def main():
    args = [a.upper() for a in sys.argv[1:]]
    full = '--FULL' in args
    want = [a for a in args if a in READERS] or list(READERS)
    os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
    failed = 0
    for c in want:
        f = os.path.join(HERE, 'out', c + '.json')
        old = json.load(open(f, encoding='utf8')) if os.path.exists(f) else None
        n0 = REQUESTS[0]
        print(c)
        try:
            r = READERS[c](None if full else old, full or not old)
            n = len(next(iter(r['series'].values()), r['load']))
            if any(len(v) != n for v in list(r['series'].values()) + ([r['load']] if r['load'] else [])):
                raise ValueError('lists of different length')
            with open(f + '.tmp', 'w', encoding='utf8') as h:
                json.dump(r, h, ensure_ascii=False)
            os.replace(f + '.tmp', f)
            print('   ', r['step'], 'from', r['first'], n, 'periods')
            for k, v in list(r['series'].items()) + ([('load', r['load'])] if r['load'] else []):
                last = max((i for i, x in enumerate(v) if x is not None), default=None)
                print('   ', f'{k:8}', 'filled', sum(x is not None for x in v), 'last', None if last is None else (last - n, v[last]))
        except Exception:
            failed += 1
            traceback.print_exc(limit=3, file=sys.stdout)
        print('    requests', REQUESTS[0] - n0)
    sys.exit(1 if failed == len(want) else 0)


if __name__ == '__main__':
    main()
