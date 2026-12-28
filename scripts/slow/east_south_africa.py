"""Official monthly and quarterly power data for eastern and southern Africa.

    python -X utf8 east_south_africa.py [--full] [ZA BW NA MU KE LS ZW UG MG]

Needs pypdf and openpyxl. Set GT_CACHE to a folder to keep downloaded files between test runs.
"""
import datetime as dt, hashlib, html, io, json, os, re, sys, time, traceback
import urllib.error, urllib.parse, urllib.request, urllib.robotparser, warnings, logging

import openpyxl, pypdf

warnings.filterwarnings('ignore', module='openpyxl')
logging.getLogger('pypdf').setLevel(logging.CRITICAL)

HERE = os.path.dirname(os.path.abspath(__file__))
UA = 'GridTrackr/0.1 (+https://gridtrackr.com)'
MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split()
FULL_MONTHS = 'January February March April May June July August September October November December'.split()

# ---------------------------------------------------------------- fetching

class Refused(Exception):
    """The site does not want this request. Never retried or worked around."""

requests_made = 0
_robots, _last, _delay = {}, {}, {}


def _get(url, timeout):
    global requests_made
    host = urllib.parse.urlsplit(url).netloc
    wait = _delay.get(host, 1.0) + _last.get(host, 0) - time.time()
    if wait > 0:
        time.sleep(wait)
    requests_made += 1
    try:
        safe = urllib.parse.quote(url, safe="%/:=&?~#+!$,;'@()*[]")
        req = urllib.request.Request(safe, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read(60_000_000)
    finally:
        _last[host] = time.time()


def _allowed(url):
    p = urllib.parse.urlsplit(url)
    base = p.scheme + '://' + p.netloc
    if base not in _robots:
        try:
            text = _get(base + '/robots.txt', 30).decode('utf8', 'replace')
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 429) or e.code >= 500:
                raise Refused(f'{base}/robots.txt answered {e.code}')
            text = ''
        if '<html' in text[:2000].lower():
            text = ''
        rp = urllib.robotparser.RobotFileParser()
        rp.parse(text.splitlines())
        _delay[p.netloc] = max(1.0, float(rp.crawl_delay(UA) or 1))
        _robots[base] = rp
    return _robots[base].can_fetch(UA, url)


def fetch(url, kind, timeout=120):
    """kind: html, pdf or xlsx. Anything else than the expected kind is an error."""
    cache = os.environ.get('GT_CACHE')
    path = cache and os.path.join(cache, hashlib.md5(url.encode()).hexdigest()[:16] + '.' + kind)
    if path and kind != 'html' and os.path.exists(path):
        return open(path, 'rb').read()
    if not _allowed(url):
        raise Refused('robots.txt does not allow ' + url)
    data = _get(url, timeout)
    if b'_Incapsula_Resource' in data[:3000]:
        raise Refused('robot check instead of the file: ' + url)
    good = {'pdf': data[:1024].lstrip()[:4] == b'%PDF', 'xlsx': data[:2] == b'PK', 'html': True}[kind]
    if not good:
        raise ValueError(f'not a {kind} file: {url}')
    if path and kind != 'html':
        with open(path, 'wb') as f:
            f.write(data)
    return data


def links(page_url, pattern):
    """All link addresses on a page that match, in page order, without repeats."""
    text = fetch(page_url, 'html').decode('utf8', 'replace')
    out = []
    for a in re.findall(r'href\s*=\s*["\']([^"\']+)["\']', text, re.I):
        a = urllib.parse.urljoin(page_url, html.unescape(a).strip())
        if re.search(pattern, a, re.I) and a not in out:
            out.append(a)
    return out


def pdf_pages(data):
    return [p.extract_text() or '' for p in pypdf.PdfReader(io.BytesIO(data)).pages]


# ---------------------------------------------------------------- periods and results

def ym(year, month):
    return f'{int(year):04d}-{int(month):02d}'


def month_no(name):
    n = MONTHS.index(name.strip().lower()[:3]) + 1
    return n


def shift(p, n):
    if '-Q' in p:
        i = int(p[:4]) * 4 + int(p[-1]) - 1 + n
        return f'{i // 4}-Q{i % 4 + 1}'
    i = int(p[:4]) * 12 + int(p[5:]) - 1 + n
    return ym(i // 12, i % 12 + 1)


def span(a, b):
    out = [a]
    while out[-1] < b:
        out.append(shift(out[-1], 1))
    return out


def number(s):
    s = re.sub(r'[\s,\u00a0]', '', s)
    return float(s)


def result(old, step, gen, load, load_is, source, unit='MWh'):
    """gen: {period: {fuel: MWh} or None}, load: {period: MWh or None} or None.
    None means read but not trusted; it also removes an older figure. Periods not mentioned keep the old figure."""
    G, L = {}, {}
    if old:
        for i, p in enumerate(span(old['first'], shift(old['first'], len(next(iter(old['series'].values()))) - 1))):
            v = {f: s[i] for f, s in old['series'].items() if s[i] is not None}
            if v:
                G[p] = v
            if old.get('load') and old['load'][i] is not None:
                L[p] = old['load'][i]
    G.update(gen)
    L.update(load or {})
    have = sorted([p for p, v in G.items() if v] + [p for p, v in L.items() if v is not None])
    if not have:
        raise ValueError('no usable period')
    P = span(have[0], have[-1])
    fuels = sorted({f for v in G.values() if v for f in v})
    r1 = lambda x: None if x is None else round(x, 1)
    for f in fuels:
        for p in P:
            v = (G.get(p) or {}).get(f)
            if v is not None and v < 0:
                raise ValueError(f'negative {f} in {p}: {v}')
    out = {'step': step, 'first': P[0], 'unit': unit,
           'series': {f: [r1((G.get(p) or {}).get(f)) for p in P] for f in fuels},
           'load': [r1(L.get(p)) for p in P] if load is not None else None,
           'load_is': load_is, 'source': source}
    return out


def quarters(old, new, months):
    """The split by fuel where a source has it per quarter only: {'2026-Q3': {fuel: MWh}} added to what is already known.
    A quarter counts when its fuels add up to the three monthly totals."""
    Q = {}
    if old and old.get('quarters'):
        q = old['quarters']
        for i, p in enumerate(span(q['first'], shift(q['first'], len(next(iter(q['series'].values()))) - 1))):
            Q[p] = {f: s[i] for f, s in q['series'].items() if s[i] is not None}
    for p, v in new.items():
        m = [months.get(ym(p[:4], 3 * int(p[-1]) - 2 + i)) for i in range(3)]
        if None in m or not near(sum(v.values()), sum(m), 0.002):
            say(f'{p}: fuels {sum(v.values()):,.0f} MWh do not fit the months {m}; left out')
            continue
        Q[p] = v
    Q = {p: v for p, v in Q.items() if v}
    if not Q:
        return None
    P = span(min(Q), max(Q))
    return {'first': P[0], 'series': {f: [None if (Q.get(p) or {}).get(f) is None else round(Q[p][f], 1) for p in P] for f in sorted({f for v in Q.values() for f in v})}}


def totals(r):
    """{month: MWh} of a result, all fuels together."""
    return {p: sum(x) for i, p in enumerate(periods_of(r)) if (x := [s[i] for s in r['series'].values() if s[i] is not None])}


def periods_of(r):
    n = len(next(iter(r['series'].values())))
    return span(r['first'], shift(r['first'], n - 1))


def check(code, r):
    """Short report: range, newest, gaps, jumps."""
    P = periods_of(r)
    tot = [None if all(s[i] is None for s in r['series'].values()) else
           sum(s[i] for s in r['series'].values() if s[i] is not None) for i in range(len(P))]
    rows = {'generation': tot}
    if r['load']:
        rows['load'] = r['load']
    print(f'{code}: {r["step"]}, fuels {", ".join(r["series"])}')
    for name, v in rows.items():
        k = [i for i, x in enumerate(v) if x is not None]
        gaps = [P[i] for i in range(k[0], k[-1] + 1) if v[i] is None]
        print(f'   {name}: {P[k[0]]} to {P[k[-1]]}, {len(k)} values, newest {v[k[-1]]:,.1f} MWh, gaps {gaps or "none"}')
        for a, b in zip(k, k[1:]):
            if v[a] > 3 * v[b] or v[b] > 3 * v[a]:
                print(f'   SUSPICIOUS {name} {P[a]} {v[a]:,.0f} -> {P[b]} {v[b]:,.0f}')
    y = {}
    for p, x in zip(P, tot):
        y.setdefault(p[:4], []).append(x)
    full = {k: round(sum(v) / 1000) for k, v in y.items() if len(v) == (4 if r['step'] == 'quarter' else 12) and None not in v}
    print('   GWh per complete year:', full)


def say(*a):
    print('   note:', *a)


# ---------------------------------------------------------------- readers

NUM = r'-?\d[\d,]*(?:\.\d+)?'


def rows_by_month(text, long_only=False):
    """(month number, rest of line) for every line that starts with a month name."""
    out = []
    for line in text.split('\n'):
        m = re.match(r'\s*(%s)[a-z]*\.*(?=[\s\d.\'-]|$)(.*)' % '|'.join(MONTHS), line, re.I)
        if m:
            out.append((month_no(m.group(1)), m.group(2)))
    return out


def near(a, b, rel=0.01, absolute=0.0):
    return abs(a - b) <= max(rel * abs(b), absolute)


def year_table(text, decimals=None):
    """Tables with one row per month and one column per year. Returns {year: {month: value}} and the Q rows {year: {q: value}}."""
    lines = text.split('\n')
    years = None
    M, Q = {}, {}
    for line in lines:
        y = re.findall(r'\b20\d\d\b', line)
        if len(y) >= 4 and not re.search(r'\d,\d|[a-z]{4,}(?<!eriod)(?<!onth)', re.sub('Period|Month', '', line)):
            if years is None:
                years = [int(x) for x in y]
                if years != list(range(years[0], years[0] + len(years))):
                    raise ValueError(f'years not in order: {line}')
            continue
        if years is None:
            continue
        m = re.match(r'\s*(%s|Q[1-4]|Total|Year)[a-z]*\s+(.*)' % '|'.join(MONTHS), line, re.I)
        if not m:
            if M and Q:
                break
            continue
        v = m.group(2).split()
        if not v or not re.match(NUM + '$', v[0]):
            continue
        # only the newest year may be shorter
        if len(v) not in (len(years), len(years) - 1):
            if m.group(1).lower() in ('total', 'year'):
                continue
            raise ValueError(f'{len(v)} figures for {len(years)} years: {line}')
        v = [float(x.replace(',', '.') if re.match(r'\d{1,3},\d$', x) else x.replace(',', '')) for x in v]
        k = m.group(1).lower()
        if k[0] == 'q' and k[1:].isdigit():
            for y, x in zip(years, v):
                Q.setdefault(y, {})[int(k[1])] = x
        elif k in MONTHS:
            for y, x in zip(years, v):
                M.setdefault(y, {})[MONTHS.index(k) + 1] = x
    if not M or any(len(M[y]) != 12 for y in years[:-1]) or not Q:
        raise ValueError('table layout has changed')
    return M, Q


def quarter_check(name, M, Q, twin=None):
    """Months whose quarter does not add up to the printed quarter become None."""
    out = {}
    for y in M:
        for mo, x in M[y].items():
            out[ym(y, mo)] = x
        for q, total in Q.get(y, {}).items():
            ms = [ym(y, 3 * q - 2 + i) for i in range(3)]
            v = [out.get(p) for p in ms]
            if None in v:
                continue
            if not near(sum(v), total):
                bad = [p for p in ms if twin and twin.get(p) == out[p]] or ms
                say(f'{name} {y}-Q{q}: months add up to {sum(v):,.0f}, printed quarter {total:,.0f}; left out {", ".join(bad)}')
                for p in bad:
                    out[p] = None
    return out


def page_with(pages, pattern, min_digits=150):
    k = [t for t in pages if re.search(pattern, t) and len(re.findall(r'\d', t)) > min_digits]
    if not k:
        raise ValueError(f'table not found: {pattern}')
    return k


# --- South Africa -------------------------------------------------------

ZA_URL = 'https://www.statssa.gov.za/publications/P4141/P4141{}{}.pdf'


def za_issue(year, month):
    """One Stats SA release: (generation {period: MWh}, distributed {period: MWh})."""
    pages = pdf_pages(fetch(ZA_URL.format(FULL_MONTHS[month - 1], year), 'pdf'))
    t4 = page_with(pages, r'Volume of electricity distributed in South Africa \(gigawatt-hours\)')[-1]
    t4 = t4[t4.index('(gigawatt-hours)'):]
    t4 = t4[:t4.index('Table 5')]
    years = [int(y) for y in re.search(r'Month((?: 20\d\d)+)', t4).group(1).split()]
    load, sums = {}, {y: 0 for y in years}
    for mo, rest in rows_by_month(t4):
        v = re.findall(r'\d\d? \d{3}(?!\d)', rest)
        if re.sub(r'\d\d? \d{3}(?!\d)', '', rest).strip() or len(v) not in (len(years), len(years) - 1):
            raise ValueError('table 4 has changed: ' + rest)
        for y, x in zip(years, v):
            load[ym(y, mo)] = number(x) * 1000
            sums[y] += number(x)
    printed = re.findall(r'\d{3} \d{3}', re.search(r'Total (.*)', t4).group(1))
    for y, x in zip(years, printed):
        if not near(sums[y], number(x), 0.001):
            raise ValueError(f'table 4 does not add up for {y}')

    t7 = page_with(pages, r'Volume of electricity by category \(gigawatt-hours\)')[-1]
    t7 = t7[t7.index('Volume of electricity by category (gigawatt-hours)'):]
    head = re.findall(r'\b([A-Z][a-z]{2})-(\d\d)\b', t7[:t7.index('Total - all producers')])
    P = []
    for a, b in head:
        p = ym(2000 + int(b), month_no(a))
        if p not in P:
            P.append(p)
    body = t7[t7.index('Total - all producers'):t7.index('National electricity supplier')]
    rows = {}
    for key, label in (('gen', 'Generated'), ('inn', 'Inflow into South Africa'), ('own', 'Consumed in power stations and auxiliary systems'),
                       ('out', 'Outflow from South Africa'), ('dist', 'Distributed in South Africa')):
        line = re.search(re.escape(label) + r' (.*)', body).group(1)
        v = re.findall(r'\d{1,2} \d{3}(?!\d)|(?<![\d,])\d{1,3}(?![\d,])', line[:line.rindex(',')])
        if len(v) < len(P):
            raise ValueError('table 7 has changed: ' + line)
        rows[key] = [number(x) for x in v[:len(P)]]
    gen = {}
    for i, p in enumerate(P):
        balance = rows['gen'][i] + rows['inn'][i] - rows['own'][i] - rows['out'][i]
        if not near(balance, rows['dist'][i], 0.001) or not near(rows['dist'][i] * 1000, load[p], 0.001):
            raise ValueError(f'{p}: generated, traded and distributed electricity do not balance')
        gen[p] = {'total': rows['gen'][i] * 1000}
    return gen, load


def za(old, full):
    today = dt.date.today()
    newest = None
    for back in (1, 2, 3):
        p = shift(ym(today.year, today.month), -back)
        try:
            gen, load = za_issue(int(p[:4]), int(p[5:]))
            newest = p
            break
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    if not newest:
        raise ValueError('no release found for the last three months')
    if full:
        # every release holds generation for five months and distribution for six years
        for k in range(5, 200, 5):
            p = shift(newest, -k)
            try:
                g, l = za_issue(int(p[:4]), int(p[5:]))
            except (ValueError, AttributeError, urllib.error.HTTPError) as e:
                say(f'history stops before the {p} release: {str(e)[:90]}')
                break
            gen = {**g, **gen}
            load = {**l, **load}
    return result(old, 'month', gen, load, 'electricity distributed in South Africa, own use of power stations not included', {
        'name': 'Statistics South Africa, release P4141', 'url': 'https://www.statssa.gov.za/?page_id=1854&PPN=P4141',
        'licence': 'Free to use, publish and distribute with Stats SA named as the source', 'terms': ZA_URL.format('October', 2026),
        'caveat': 'Total of all producers, not split by fuel; the newest figures are preliminary.'})


# --- Botswana -----------------------------------------------------------

def bw_split(pages):
    """Table 2: {'2026-Q3': {fuel: MWh}}"""
    for t in pages[::-1]:
        m = re.search(r'Generation by Source in MWH:\s*(First|Second|Third|Fourth) Quarter (20\d\d)', t, re.I)
        body = m and t[m.end():m.end() + 300].split('ELECTRICITY GENERATION')[0]
        if not m or 'Coal' not in body:
            continue
        v = {k: number(x) for k, x in re.findall(r'(Coal|Solar|Diesel|Total)\s+(\d[\d,]*(?:\.\d+)?)', body)}
        extra = set(re.findall(r'(?m)^\s*([A-Z][A-Za-z ]+?)\s+\d[\d,.]*\s+\d', body)) - set(v)
        if extra or not near(sum(x for k, x in v.items() if k != 'Total'), v.get('Total', 0), 0.001):
            raise ValueError(f'table 2 has changed: {body}')
        return {f"{m[2]}-Q{['first', 'second', 'third', 'fourth'].index(m[1].lower()) + 1}": {'coal': v['Coal'], 'solar': v['Solar'], 'oil': v['Diesel']}}
    return {}


def bw(old, full):
    page = 'https://www.statsbots.org.bw/latest-publications'
    L = links(page, r'Electricity.*(Generation|Distribution).*\.pdf$')
    if not L:
        raise ValueError('no electricity brief on the publications page')
    pages = pdf_pages(fetch(L[0], 'pdf'))
    cut = lambda pat: (lambda t: t[re.search(pat, t).start():])(page_with(pages, pat, 700)[-1])
    G = year_table(cut(r'Table 3:\s*Physical Volume of Electricity Generation \(MWH\)'))
    D = year_table(cut(r'Table 11:\s*Physical Volume of Electricity Distribution \(MWh\)'))
    gen = quarter_check('generation', *G)
    load = quarter_check('distribution', *D, twin=gen)
    r = result(old, 'month', {p: x and {'total': x} for p, x in gen.items()}, load,
                  'electricity generated plus imported and distributed in Botswana, grid losses included', {
        'name': 'Statistics Botswana', 'url': page,
        'licence': 'Free to use, publish and distribute with Statistics Botswana named as the source',
        'terms': 'https://www.statsbots.org.bw/terms-use',
        'caveat': 'Published four times a year; the split by fuel exists per quarter only, since the third quarter of 2024. Oil is diesel.'})
    split = bw_split(pages)
    if full or not (old and old.get('quarters')):                  # each brief has the fuels of its own quarter only
        for n in range(1, 10):
            for u in links(f'{page}?page={n}', r'publications/Electricity.*(Generation|Distribution).*\.pdf$'):
                try:
                    split = {**bw_split(pdf_pages(fetch(u, 'pdf'))), **split}
                except (ValueError, urllib.error.HTTPError) as e:
                    say(f'{u}: {str(e)[:90]}')
    r['quarters'] = quarters(old, split, totals(r))
    return r


# --- Namibia ------------------------------------------------------------

NA_PAGE = 'https://nsa.org.na/statistics/product/sector-electricity'


def na_table(pages, title, report):
    """Two figures per month from the tables 'Electricity sources' and 'Electricity sales'."""
    for t in pages:
        if not re.search(title, t):
            continue
        R = []
        for line in t.split('\n'):
            m = re.match(r'\s*([A-Z][a-z]{2,8})\s+(\d[\d ,]*?\d)\s{2,}(\d[\d ,]*?)(?:\s{2,}20\d\d)?\s*$', line)
            if m and m.group(1)[:3].lower() in MONTHS:
                R.append((month_no(m.group(1)), number(m.group(2)), number(m.group(3))))
        if len(R) < 13:
            continue
        # the last row is the month of the report, or the one before
        last = next((q for q in (report, shift(report, -1)) if int(q[5:]) == R[-1][0]), None)
        if not last:
            raise ValueError('the table does not end with the month of the report')
        if [r[0] for r in R] != [i % 12 + 1 for i in range(len(R))]:
            raise ValueError('months out of order in the table')
        P = [shift(last, i - len(R) + 1) for i in range(len(R))]
        printed = set(re.findall(r'(?m)(?:^|\s)(20\d\d)\s*$', t))
        if not printed or not printed <= {q[:4] for q in P}:
            raise ValueError(f'years do not fit the rows: {sorted(printed)}, {len(R)} rows')
        return {q: r[1:] for q, r in zip(P, R)}
    raise ValueError('table not found')


NA_STATIONS = (('hydro', r'Ruacana'), ('other', r'Independent Power Producer|\bIPPs?\b(?! *\))'), ('solar', r'Omburu'), ('coal', r'Van Eck'),
               ('oil', r'Anixas(?: Power)?(?: ?[12])?'))


def na_stations(pages):
    """{fuel: MWh} from the sentences on own generation; only stations the report states."""
    x = ' '.join(pages[1:4])
    x = re.sub(r'-\s*\n?\s*(?=[a-z])', '', x)
    x = re.sub(r'\s+', ' ', x).replace('StaPon', 'Station').replace('generaPng', 'generating')
    out, seen = {}, set()
    marks = re.compile('|'.join(f'(?P<{f}>{p})' for f, p in NA_STATIONS))
    for s in re.split(r'(?<=[a-z)%A-Z])\. |•|, while |\. (?=[A-Z])', x):
        s = re.sub(r'\(IPPs?\)', '', s)
        if len(s) > 600:
            continue
        who = [(m.lastgroup, m.group(0)) for m in marks.finditer(s)]
        if not who:
            continue
        if re.search(r'(?i)did not|zero electricity|no electricity', s) and not re.search(r'\d MWh', s):
            for f, w in who:
                if (f, w) not in seen:
                    seen.add((f, w))
                    out.setdefault(f, 0.0)
            continue
        mwh = re.findall(r'(\d{1,3}(?:[ ,]\d{3})+|\d+(?:\.\d+)?) ?MWh', s)
        if len(mwh) != len(who) or re.search(r'(?i)month of \w+ 20\d\d stood|import|export', s):
            continue
        for (f, w), v in zip(who, mwh):
            if (f, w) in seen:
                continue
            seen.add((f, w))
            out[f] = out.get(f, 0.0) + number(v)
    return out


def na_issue(url, report):
    """Tables and stations of one report. A report without readable tables can still state its stations."""
    pages = pdf_pages(fetch(url, 'pdf'))
    try:
        src = na_table(pages, r'(?i)Electricity Sources in MWH', report)
        sales = na_table(pages, r'(?i)Electricity Sales in MWH', report)
        problem = None
    except ValueError as e:
        src, sales, problem = {}, {}, e
    return src, sales, na_stations(pages), problem


def na(old, full):
    page = fetch(NA_PAGE, 'html').decode('utf8', 'replace')
    found = {}
    for f in re.findall(r'/cms-media/api/media/file/[^"\\ <>]*?\.pdf', page):
        m = re.search(r'(?i)(%s)[a-z]*[-_ ]*(20\d\d)' % '|'.join(MONTHS), urllib.parse.unquote(f).split('/')[-1])
        if m and re.search('(?i)electricity', f):
            p = ym(m.group(2), month_no(m.group(1)))
            if p < ym(dt.date.today().year, dt.date.today().month):
                found.setdefault(p, 'https://nsa.org.na' + f)
    if not found:
        raise ValueError('no reports on the page')
    todo = sorted(found) if full else sorted(found)[-3:]
    src, sales, split = {}, {}, {}
    for p in todo:
        try:
            a, b, c, problem = na_issue(found[p], p)
        except pypdf.errors.PyPdfError as e:
            a, b, c, problem = {}, {}, {}, e
        if problem:
            say(f'report {p}: {problem}' + ('; stations read' if c else ''))
            if p == todo[-1]:
                raise ValueError('newest report not readable')
        src.update(a)
        sales.update(b)
        split[p] = c
    gen, load = {}, {}
    for p, (own, imp) in src.items():
        s = split.get(p) or {}
        if s and near(sum(s.values()), own):
            gen[p] = s
        else:
            if s:
                say(f'{p}: stations named in the text give {sum(s.values()):,.0f} of {own:,.0f} MWh; total kept, no split')
            gen[p] = {'total': own}
        load[p] = own + imp - sales[p][1] if p in sales else None
    if old:
        # a month whose report is not read again keeps its split
        P = periods_of(old)
        for i, p in enumerate(P):
            v = {f: s[i] for f, s in old['series'].items() if s[i] is not None and f != 'total'}
            if p in gen and 'total' in gen[p] and p not in split and v and near(sum(v.values()), gen[p]['total']):
                gen[p] = v
    return result(old, 'month', gen, load, 'own generation plus imports minus exports, grid losses included', {
        'name': 'Namibia Statistics Agency, data from NamPower', 'url': NA_PAGE,
        'licence': 'Free reproduction with the Namibia Statistics Agency named as the source', 'terms': 'https://nsa.org.na/disclaimer',
        'caveat': 'Independent producers are shown as other, because the reports do not say which fuel they use.'})


# --- Mauritius ----------------------------------------------------------

MU_PAGE = 'https://statsmauritius.govmu.org/Pages/Statistics/By_Subject/Energy_Water/Energy_Water.aspx'
MU_FUELS = {'hydro': 'hydro', 'landfill gas': 'biomass', 'photovoltaic': 'solar', 'wind': 'wind', 'bagasse': 'biomass',
            'diesel, fuel oil & kerosene': 'oil', 'coal': 'coal'}


def mu(old, full):
    L = links(MU_PAGE, r'Electricity_Generation_M_.*\.xlsx')
    if not L:
        raise ValueError('no monthly generation file on the page')
    ws = openpyxl.load_workbook(io.BytesIO(fetch(L[0], 'xlsx')), data_only=True).worksheets[0]
    R = [r for r in ws.iter_rows(values_only=True) if any(c is not None for c in r)]
    if '(kWh)' not in ' '.join(str(c) for c in R[0] if c):
        raise ValueError('unit is no longer kWh')
    h = next(i for i, r in enumerate(R) if 'Month / Year' in str(r[0]))
    cols = [(i, ym(c.year, c.month)) for i, c in enumerate(R[h]) if hasattr(c, 'year')]
    if [p for _, p in cols] != span(cols[0][1], cols[-1][1]):
        raise ValueError('months out of order')
    rows, total = {}, None
    for r in R[h + 1:]:
        name = re.sub(r'\s*\d$', '', str(r[0] or '').strip()).lower()
        if name in MU_FUELS:
            rows[name] = r
        elif name == 'total electricity generated':
            total = r
        elif name and name not in ('renewable source', 'non-renewable source') and isinstance(r[cols[-1][0]], (int, float)):
            raise ValueError('new line in the table: ' + name)
    if set(rows) != set(MU_FUELS) or not total:
        raise ValueError('lines are missing from the table')
    gen = {}
    for i, p in cols:
        v = {}
        for name, r in rows.items():
            if isinstance(r[i], (int, float)):
                v[MU_FUELS[name]] = v.get(MU_FUELS[name], 0) + r[i] / 1000
        if not near(sum(v.values()), total[i] / 1000):
            say(f'{p}: fuels {sum(v.values()):,.0f}, total {total[i] / 1000:,.0f}; left out')
            v = None
        gen[p] = v
    return result(old, 'month', gen, None, None, {
        'name': 'Statistics Mauritius, data from the Central Electricity Board', 'url': MU_PAGE,
        'licence': 'Free to reproduce with the source and address named; other uses need approval',
        'terms': 'https://statsmauritius.govmu.org/Pages/CopyrightNotice.aspx',
        'caveat': 'Electricity that independent producers use themselves is not included.'})


# --- Kenya --------------------------------------------------------------

KE_PAGE = 'https://www.knbs.or.ke/leading-economic-indicators/'


def ke_rows(text):
    """{period: [figures]}; '-' is None. The year stands in the row, or on a line of its own above."""
    rows, year = [], None
    for line in text.split('\n'):
        y = re.match(r'\s*(20\d\d)\s*\*?\s*$', line)
        if y:
            year = int(y.group(1))
            continue
        m = re.match(r"\s*(%s)[a-z]*\.*\s*(?:['-]\s*(\d\d)(?=\s))?[\s.]*(.*)" % '|'.join(MONTHS), line, re.I)
        if not m:
            continue
        v = [None if x == '-' else number(x) for x in re.findall(r'(?<!\S)(?:%s|-)(?!\S)' % NUM, m.group(3))]
        if len(v) < 4:
            continue
        if m.group(2):
            year = 2000 + int(m.group(2))
        rows.append([month_no(m.group(1)), year, v, bool(m.group(2))])
        if not m.group(2):
            year = None
    # give every run of rising months one year
    runs = []
    for r in rows:
        if runs and not r[3] and r[1] is None and r[0] > runs[-1][-1][0]:
            runs[-1].append(r)
        elif runs and r[3] and runs[-1][-1][1] == r[1]:
            runs[-1].append(r)
        else:
            runs.append([r])
    ys = [u[0][1] for u in runs]
    known = [(i, y) for i, y in enumerate(ys) if y]
    if not known:
        raise ValueError('no year in the table')
    for i in range(len(ys)):
        guess = known[0][1] + i - known[0][0]
        if ys[i] is None:
            ys[i] = guess
        elif ys[i] != guess:
            raise ValueError('years do not follow each other')
    out = {}
    for y, u in zip(ys, runs):
        for r in u:
            out[ym(y, r[0])] = r[2]
    P = sorted(out)
    # a month the bulletin skips stays empty; months out of order mean that labels are wrong
    if list(out) != P or len(P) != len(rows) or len(span(P[0], P[-1])) - len(P) > 2:
        raise ValueError('months missing or out of order in the table')
    return out


def ke_issue(url):
    A = B = None
    # the two tables follow each other in the second half of the bulletin
    for page in list(pypdf.PdfReader(io.BytesIO(fetch(url, 'pdf'))).pages)[20:]:
        t = page.extract_text() or ''
        if len(re.findall(r'\d', t)) > 150:
            if re.search(r'(?i)Local\s+Electricity\s+Generation\s+by\s+Source', t):
                A = t
            if re.search(r'(?i)Generation\s+and\s+Consumption\s+of\s+Electr?icity|GENERATION\s+AND\s+CONSUMPTION\s+OF\s+ELECTRICITY', t):
                B = t
                break
    if not A or not B:
        raise ValueError('electricity tables not found')
    head = re.sub(r'\s+', '', A).lower()
    wide = bool(re.search(r'hydrogeo-thermalthermal[1*]*windsolarco-generationtotal', head))
    if not wide and not re.search(r'hydrogeo-thermalthermal[1*]*total', head):
        raise ValueError('columns of the generation table have changed')
    if not re.search(r'(?i)kwh\s*million|million\s*kwh', A + B):
        raise ValueError('unit not found')
    names = ['hydro', 'geothermal', 'thermal'] + (['wind', 'solar', 'biomass'] if wide else [])
    gen, load, notes = {}, {}, []
    extra = {}
    for p, n in ke_rows(B).items():
        z = [x or 0.0 for x in n]
        # local generation, imports by country, imports total, [emergency plants], supply, KPLC sales, ..., exports, ...
        hit = None
        for k in range(2, 5):
            if len(z) > k + 1 and near(sum(z[1:k]), z[k], 0.02, 0.11):
                if near(z[0] + z[k], z[k + 1], 0.001, 0.15):
                    hit = (0.0, k + 1)
                elif len(z) > k + 2 and near(z[0] + z[k] + z[k + 1], z[k + 2], 0.001, 0.15):
                    hit = (z[k + 1], k + 2)
                if hit:
                    break
        if not hit:
            notes.append(f'{p}: supply line does not add up')
            continue
        extra[p] = (z[0], hit[0])
        rest, raw = z[hit[1] + 1:], n[hit[1] + 1:]
        exports = None
        for j in range(3, len(rest)):
            if raw[0] and raw[j] and near(rest[0] + rest[1], rest[j], 0.002, 0.15):
                exports = rest[j - 1]
        if exports is None and len(rest) in (3, 4) and near(sum(rest[1:-1]), rest[-1], 0.01, 0.02):
            exports = rest[-1]
        if exports is not None:
            load[p] = (z[hit[1]] - exports) * 1000
    for p, n in ke_rows(A).items():
        if len(n) != len(names) + 1:
            notes.append(f'{p}: {len(n)} figures in the generation line')
            continue
        v = {f: x for f, x in zip(names, n) if x is not None}
        if not near(sum(v.values()), n[-1]):
            notes.append(f'{p}: fuels {sum(v.values()):,.1f}, total {n[-1]:,.1f} GWh')
            continue
        if p in extra:
            if not near(extra[p][0], n[-1]):
                notes.append(f'{p}: the two tables differ, {n[-1]:,.1f} and {extra[p][0]:,.1f} GWh')
                continue
            v['thermal'] += extra[p][1]
        elif '2007-07' <= p <= '2017-12':
            notes.append(f'{p}: emergency plants not known')
            continue
        gen[p] = {f: x * 1000 for f, x in v.items()}
    return gen, load, notes


def ke(old, full):
    found, order = {}, []
    for k in range(1, 12 if full else 2):
        L = links(KE_PAGE + (f'page/{k}/' if k > 1 else ''), r'/uploads/.*(indicator|LEI-).*\.pdf')
        if not L:
            break
        for u in L:
            m = re.search(r'(?i)(%s)[a-z]*-(20\d\d)' % '|'.join(MONTHS), u.split('/')[-1])
            if m:
                found.setdefault(ym(m.group(2), month_no(m.group(1))), u)
    if not found:
        raise ValueError('no issues on the page')
    P = sorted(found)
    if full:
        # an issue covers a year or more: two a year, and every issue where few are left
        keep = [p for p in P if p[5:] in ('06', '12') or p == '2009-08'] + P[-2:]
        for i, p in enumerate(P):
            if p[:4] in ('2007', '2008', '2017', '2018', '2019', '2021', '2022') and (i == 0 or i % 3 == 0 or p[:4] in ('2017', '2019', '2021')):
                keep.append(p)
        P = sorted(set(keep))
    else:
        P = P[-2:]
    gen, load, bad, lines = {}, {}, {}, {}
    for p in P:
        try:
            g, l, notes = ke_issue(found[p])
        except (ValueError, pypdf.errors.PyPdfError, urllib.error.HTTPError) as e:
            say(f'issue {p} not usable: {e}')
            if p == P[-1]:
                raise
            continue
        for q, v in g.items():
            lines.setdefault((q, tuple(sorted(v.items()))[:2]), p)
        gen.update(g)
        load.update(l)
        for x in notes:
            bad.setdefault(x[:7], x)
    for p in sorted(bad):
        if p not in gen:
            say(bad[p] + '; left out')
    # misprints that still add up: a line copied from another month, or geothermal swapped with thermal
    seen = {}
    for p in sorted(gen):
        seen.setdefault(tuple(sorted(gen[p].items()))[:2], []).append(p)
    drop = {}
    for line, ps in seen.items():
        for p in ps if len(ps) > 1 else []:
            # genuine when an issue had it before the other months had even begun
            if not all(q == p or lines.get((p, line), '9999') < q for q in ps):
                drop[p] = 'same line as ' + ', '.join(q for q in ps if q != p)
    for p in gen:
        a, b = (gen.get(shift(p, d)) for d in (-1, 1))
        if a and b:
            a, b, x = a['geothermal'], b['geothermal'], gen[p]['geothermal']
            if near(a, b, 0.25) and not near(x, (a + b) / 2, 0.4):
                drop[p] = f'geothermal {x / 1000:,.0f} GWh between {a / 1000:,.0f} and {b / 1000:,.0f}, probably a misprint'
    for p in sorted(drop):
        say(f'{p}: {drop[p]}; left out')
        gen[p] = None
    return result(old, 'month', gen, load, 'generation plus imports minus exports, grid losses included', {
        'name': 'Kenya National Bureau of Statistics, data from Kenya Power', 'url': KE_PAGE,
        'licence': 'All rights reserved', 'terms': None,
        'caveat': 'Figures of the current year are provisional.'})


# --- Lesotho ------------------------------------------------------------

def ls(old, full):
    page = 'https://www.lhda.org.ls/'
    L = links(page, r'ElectricityBilledtoLEC\.pdf')
    if not L:
        raise ValueError('no file on the page')
    gen, load, year = {}, {}, []
    text = '\n'.join(pdf_pages(fetch(L[0], 'pdf')))
    if 'Load (MWh) Gen. (MWh) LEC(MWh) Export (MWh)' not in re.sub(r'[ \t]+', ' ', text):
        raise ValueError('columns have changed')
    for line in text.split('\n'):
        m = re.match(r'([A-Z][a-z]{2,3})-(\d\d) (?:\d+ )?([\d,]+) (-?[\d,]+) (-?[\d,]+) (-?[\d,]+) -?\d+ -?\d+ -?\d+ M', line)
        if m:
            p = ym((1900 if int(m.group(2)) > 90 else 2000) + int(m.group(2)), month_no(m.group(1)))
            l, g, lec, exp = (number(x) for x in m.groups()[2:])
            if l == 0:
                if not p.startswith('2000-01'):
                    year.append((p, 0, 0))
                continue
            year.append((p, l, g))
            if p in load:
                raise ValueError(f'{p} stands twice in the table')
            load[p] = l
            if g < 0:
                say(f'{p}: the station took {-g:,.0f} MWh from the grid; generation left out')
                gen[p] = None
            elif near(lec + exp, g, 0.01, 60):
                gen[p] = {'hydro': g}
            else:
                say(f"{p}: generated {g:,.0f}, sold plus exported {lec + exp:,.0f} MWh; generation left out")
                gen[p] = None
            continue
        m = re.match(r'((?:19|20)\d\d)/\d\d ([\d,]+) ([\d,]+) ', line)
        if m:
            a, b = sum(x[1] for x in year), sum(x[2] for x in year)
            if not near(a, number(m.group(2))) or not near(b, number(m.group(3))):
                say(f'year {m.group(1)}: months add up to load {a:,.0f} and generation {b:,.0f}, printed {m.group(2)} and {m.group(3)}')
                for p, *_ in year:
                    if not near(a, number(m.group(2))):
                        load[p] = None
                    if not near(b, number(m.group(3))):
                        gen[p] = None
            year = []
        elif re.match(r'[A-Z][a-z]{2,3}-\d\d ', line):
            raise ValueError('line not understood: ' + line[:80])
    if len(load) < 250:
        raise ValueError('too few months')
    return result(old, 'month', gen, load, "Lesotho's electricity load as metered for the national utility LEC", {
        'name': 'Lesotho Highlands Development Authority', 'url': page,
        'licence': 'No terms found', 'terms': None,
        'caveat': "Generation of the 'Muela hydropower station only; smaller plants are not in the source."})


# --- Zimbabwe -----------------------------------------------------------

def zw_split(pages, p, total):
    """The two large stations, in GWh, from the text of the report on that quarter; the independent producers are the rest."""
    t = re.sub(r'\s+', ' ', ' '.join(pages))
    v = {}
    for f, name in (('coal', 'Hwange'), ('hydro', 'Kariba')):
        m = re.search(name + r' Power Station (?:which )?generated (?:a total of )?([\d,.]+) ?GWh of electricity, (?:representing|constituting) ([\d.]+) percent', t)
        if not m or not total or abs(number(m[1]) * 1e5 / total - float(m[2])) > 0.2:
            say(f'{p}: {name} not found, or its share does not fit')
            return {}
        v[f] = number(m[1]) * 1000
    return {p: {**v, 'other': total - sum(v.values())}}


def zw(old, full):
    page = 'https://zimstat.co.zw/energy-statistics/'
    L = {}
    for u in links(page, r'\.pdf$'):
        m = re.search(r'/(20\d\d)/Q([1-4])/|Q([1-4])[ _-](20\d\d)', u)
        if m and re.search(r'(?i)IEG|electricity', u):
            L.setdefault((m.group(1) or m.group(4), m.group(2) or m.group(3)), u)
            if not re.search('(?i)IMP', u):                        # the report on electricity alone goes before the one that has mining too
                L[m.group(1) or m.group(4), m.group(2) or m.group(3)] = u
    if not L:
        raise ValueError('no report on the page')
    pages = {k: pdf_pages(fetch(u, 'pdf')) for k, u in L.items() if k == max(L) or full or not (old and old.get('quarters'))}
    t = page_with(pages[max(L)], r'Volume of Electricity Generation in GWh', 300)[-1]
    t = t[t.index('Volume of Electricity Generation in GWh'):]
    t = t[:re.search(r'Appendix\s+B', t).start()]
    gen = quarter_check('generation', *year_table(t))
    r = result(old, 'month', {p: x and {'total': x * 1000} for p, x in gen.items()}, None, None, {
        'name': 'Zimbabwe National Statistics Agency', 'url': page,
        'licence': 'ZIMSTAT copyright', 'terms': None,
        'caveat': 'Published four times a year; the split exists per quarter only: coal is the Hwange station, hydro the Kariba station, other the independent producers.'})
    M, split = totals(r), {}
    for (y, q), x in sorted(pages.items()):
        m = [M.get(ym(y, 3 * int(q) - 2 + i)) for i in range(3)]
        split |= zw_split(x, f'{y}-Q{q}', None if None in m else sum(m))
    r['quarters'] = quarters(old, split, M)
    return r


# --- Uganda -------------------------------------------------------------

UG_FUELS = {
    'hydro': 'KIIRA& NALUBAALE|BUJAGALI ELECTRICITY LIMITED|ISIMBA|KARUMA|ACHWA 2|ACHWA 1|KASESE COBALT COMPANY LIMITED|KILEMBE MINES LIMITED (KML)|'
             'MAJI-POWER BUGOYE-LIMITED|KABALEGA HYDROMAX|AEMS-MPANGA|ECOPOWER-ISHASHA|MUVUMBE HYDRO (U) LIMITED|ELGON HYDRO SITI|RWIMI|NYAMWAMBA|LUBILIA|'
             'NKUSI (PA TECHNICAL)|HYDROMAX NKUSI (WAKI)|MAHOMA|SINDILA|ZIBA|SITI 2|NDUGUTU|TIMEX BUKINDA|NYAMAGASANI 2|RWENZORI HYDRO|KAKAKA|KIKAGATI|'
             'NYAMWAMBA 2|SM HYDRO|GENMAX NYAGAK (NYAGAK III)|KIGWABYA',
    'biomass': 'KAKIRA SUGAR WORKS|KINYARA SUGAR WORKS|SAIL KALIRO|SCOUL|MAYUGE SUGAR|VICTORIA SUGAR',
    'solar': 'ACCESS SOLAR|TORORO SOLAR (NORTH)|XSABO SOLAR|XSABO NKONGE SOLARLINE|EMERGING SOLAR POWER (BUFULUBI)|'
             'TORORO PV POWER PROJECT (TORORO PV POWER CO. LTD)|ITUKA WEST NILE UG LTD|BUSITEMA',
    'oil': 'UEGCL NAMANVE (JACOBSEN)|ELECTROMAXX (U) LIMITED'}


def ug_sheet(ws):
    R = list(ws.iter_rows(values_only=True))
    h = next(r for r in R if 'QUARTER' in r)
    qi = h.index('QUARTER')
    names = {i: re.sub(r'\s+', ' ', str(c)).strip().upper() for i, c in enumerate(h) if c and i > qi}
    D = {}
    for r in R:
        if re.match(r'20\d\d$', str(r[qi - 1])) and re.match(r'Q[1-4]$', str(r[qi])):
            D[f'{r[qi - 1]}-{r[qi]}'] = {n: r[i] for i, n in names.items() if isinstance(r[i], (int, float))}
    return set(names.values()), D


def ug(old, full):
    page = 'https://www.era.go.ug/energy-generated-to-the-national-grid/'
    L = links(page, r'Generation_Statistics.*\.xls[xm]$')
    if not L:
        raise ValueError('no generation file on the page')
    wb = openpyxl.load_workbook(io.BytesIO(fetch(L[0], 'xlsx')), data_only=True)
    names, G = ug_sheet(wb['Energy Generated (MWh)'])
    _, S = ug_sheet(wb['Energy Sold to UETCL (MWh)'])
    fuel = {n: f for f, s in UG_FUELS.items() for n in s.split('|')}
    if names - set(fuel):
        raise ValueError(f'new plants, fuel not known: {sorted(names - set(fuel))}')
    flat = {}
    for r in wb['Generated'].iter_rows(values_only=True, min_row=2):
        if r[0] and re.match(r'20\d\d$', str(r[1])) and isinstance(r[3], (int, float)):
            flat[f'{r[1]}-{r[2]}'] = flat.get(f'{r[1]}-{r[2]}', 0) + r[3]
    gen = {}
    for p, v in G.items():
        gen[p] = {}
        for n, x in v.items():
            gen[p][fuel[n]] = gen[p].get(fuel[n], 0) + x
        total = sum(v.values())
        if any(S.get(p, {}).get(n) for n in ('IDA AGGREKO MUTUNDWE', 'AGGREKO KIIRA')):
            say(f'{p}: emergency plants sold electricity but are missing from the generation sheet; left out')
            gen[p] = None
        elif not near(total, flat.get(p, 0)):
            say(f'{p}: the two sheets differ, {total:,.0f} and {flat.get(p, 0):,.0f} MWh; left out')
            gen[p] = None
    # a large station with exactly the same figure in two quarters: one of them is a copying mistake
    for n in names:
        seen = {}
        for p in sorted(G):
            if G[p].get(n, 0) > 0.03 * sum(G[p].values()):
                seen.setdefault(G[p][n], []).append(p)
        sold_name = n.replace('KIIRA&', 'KIIRA &')
        for x, ps in seen.items():
            if len(ps) < 2:
                continue
            sold = [S.get(p, {}).get(sold_name) for p in ps]
            for p, s in zip(ps, sold):
                # kept only when the separate sales figure of that quarter fits it
                if s is None or sold.count(s) > 1 or not (0 <= x - s <= 0.02 * x):
                    say(f'{p}: {n} has the same {x:,.0f} MWh as {", ".join(q for q in ps if q != p)}; quarter left out')
                    gen[p] = None
    return result(old, 'quarter', gen, None, None, {
        'name': 'Electricity Regulatory Authority Uganda', 'url': page,
        'licence': 'Personal, non-commercial use only', 'terms': 'https://www.era.go.ug/legal-disclaimer/',
        'caveat': 'Added up from the figures per power plant; quarters with a repeated figure for a large station are left out.'})


# --- Madagascar ---------------------------------------------------------

MG_LIST = 'https://www.instat.mg/thematique/economie'
MG_FILE = 'https://www.instat.mg/documents/upload/main/INSTAT_TBE{}.pdf'
MG_HISTORY = ('01_10-2010 02_01-2011 04_07-2011 06_01-2012 08_07-2012 10_01-2013 12_07-2013 14_01-2014 16_07-2014 18_01-2015 20_08-2015 22_01-2016 23_05-2016 '
              '24_08-2016 26_01-2017 28_08-2017 30_01-2018 32_08-2018 34_01-2019 36_08-2019 38_01-2020 42_01-2021 44_07-2021 46_01-2022 '
              '47_04-2022 48_07-2022 51_05-2023 53_01-2024 56_10-2024 57_01-2025.pdf 58_04-2025').split()
MG_MONTHS = {'janv': 1, 'jan': 1, 'févr': 2, 'fév': 2, 'fev': 2, 'mars': 3, 'mar': 3, 'avr': 4, 'mai': 5, 'juin': 6, 'juil': 7, 'jui': 7, 'août': 8, 'aoû': 8,
             'aout': 8, 'sept': 9, 'sep': 9, 'oct': 10, 'nov': 11, 'déc': 12, 'dec': 12}


def mg_issue(url):
    reader = pypdf.PdfReader(io.BytesIO(fetch(url, 'pdf')))
    for page in reader.pages:
        t = page.extract_text() or ''
        if re.search(r'(?i)consommation\s+d.{0,3}.lectricit', t) and 'JIRAMA' in t and len(re.findall(r'\d{2,3}\s\d{3}', t)) > 60:
            break
    else:
        raise ValueError('electricity table not found')
    text = page.extract_text(extraction_mode='layout')
    if not re.search(r'(?i)MWh', text) or not re.search(r'(?is)total.*hydraulique.*thermique', text):
        raise ValueError('columns have changed')
    gen, load, bad = {}, {}, []
    n = 0
    for line in text.split('\n'):
        m = re.match(r'\s*([a-zéûA-Z]{3,5})\.?[\s-]*(\d\d)\s{2,}(.*)', line)
        if not m or m.group(1).lower() not in MG_MONTHS:
            continue
        n += 1
        p = ym(2000 + int(m.group(2)), MG_MONTHS[m.group(1).lower()])
        # a p after a figure means provisional
        v = [None if re.match(r'n\.?[cd]', x) else number(x) for x in re.split(r'\s{2,}', re.sub(r'(?<=\d)\s*p\b', '', m.group(3)).strip())]
        if len(v) < 5 or None in v[:3] or not near(v[1] + v[2], v[0]):
            bad.append(f'{p}: line does not add up: {m.group(3).strip()[:70]}')
            continue
        gen[p] = {'hydro': v[1], 'thermal': v[2]}
        c = v[4:]
        if None not in c and near(sum(c[1:]), c[0]):
            load[p] = c[0]
        else:
            bad.append(f'{p}: consumption not stated or does not add up')
    if n < 20:
        raise ValueError(f'only {n} months found')
    return gen, load, bad


def mg(old, full):
    urls = []
    for k in range(1, 7):
        for u in links(MG_LIST + (f'?page={k}' if k > 1 else ''), r'/p/tableau-de-bord-de-leconomie-tbe-n0-\d+'):
            urls += [x for x in links(u, r'/upload/main/.*TBE.*\.pdf') if x not in urls][:1]
            if not full:
                break
        if urls and (not full or k >= 2):
            break
    if not urls:
        raise ValueError('no issue on the list')
    todo = ([MG_FILE.format(x) for x in MG_HISTORY] if full else []) + urls[::-1]
    gen, load, bad = {}, {}, {}
    for u in dict.fromkeys(todo):
        try:
            g, l, b = mg_issue(u)
        except (ValueError, pypdf.errors.PyPdfError, urllib.error.HTTPError) as e:
            say(f'{u.split("/")[-1]} not usable: {e}')
            if u == todo[-1]:
                raise
            continue
        gen.update(g)
        load.update(l)
        for x in b:
            bad[x[:7]] = x
    for p in sorted(bad):
        if p not in gen or p not in load:
            say(bad[p])
    return result(old, 'month', gen, load, 'electricity billed to customers of the utility JIRAMA, grid losses not included', {
        'name': 'INSTAT Madagascar, data from JIRAMA', 'url': MG_LIST,
        'licence': 'No terms found', 'terms': None,
        'caveat': 'Grids of the utility JIRAMA only.'})


# Not in the daily job: Stats SA answers programs with a robot check, and KNBS's site leaves out a certificate that Linux needs.
READERS = {'BW': bw, 'NA': na, 'MU': mu, 'LS': ls, 'ZW': zw, 'UG': ug, 'MG': mg}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    full = '--full' in sys.argv
    os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
    failed = []
    for code in args or list(READERS):
        path = os.path.join(HERE, 'out', code + '.json')
        old = json.load(open(path, encoding='utf8')) if os.path.exists(path) else None
        before = requests_made
        try:
            r = READERS[code](None if full else old, full or old is None)
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='utf8') as f:
                json.dump(r, f, ensure_ascii=False)
            os.replace(tmp, path)
            check(code, r)
        except Exception as e:
            failed.append(code)
            print(f'{code}: FAILED, old result kept: {type(e).__name__}: {e}')
            if '--trace' in sys.argv:
                traceback.print_exc()
        print(f'   {requests_made - before} requests')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
