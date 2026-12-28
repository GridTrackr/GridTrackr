"""Readers: Singapore, Kazakhstan, Tajikistan, Malaysia, Brunei, Pakistan, Vietnam, Myanmar, Bhutan.

python -X utf8 south_asia.py [--full] [SG KZ ...]     writes out/<code>.json

VN is EVN's monthly report. VN_daily is EVN's daily table by fuel (a different, fresher page of the same owner).
"""
import calendar, csv, html, io, json, os, re, sys, time
import urllib.error, urllib.parse, urllib.request
from datetime import date, timedelta

UA = 'GridTrackr/0.1 (+https://gridtrackr.com)'
HERE = os.path.dirname(os.path.abspath(__file__))
FULL_LIMIT = int(os.environ.get('FULL_LIMIT', 185))    # pages read at most in one --full run of a page-per-day source
TODAY = date.today()
requests, _last = 0, {}


class Changed(Exception):
    """The source does not look as expected: stop instead of giving wrong figures."""


def need(ok, text):
    if not ok:
        raise Changed(text)


def fetch(url, data=None, headers=None, limit=40_000_000):
    global requests
    url = urllib.parse.quote(url, safe="%/:=&?~#+!$,;'@()*[]")
    host = urllib.parse.urlsplit(url).netloc
    for attempt in (1, 2, 3):
        wait = _last.get(host, 0) + 1 - time.time()
        if wait > 0:
            time.sleep(wait)
        requests += 1
        try:
            q = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Accept': '*/*', **(headers or {})})
            with urllib.request.urlopen(q, timeout=90) as r:
                b = r.read(limit + 1)
            need(len(b) <= limit, f'{url}: larger than {limit} bytes')
            return b
        except urllib.error.HTTPError as e:
            if e.code not in (500, 502, 503, 504) or attempt == 3:
                raise                       # a refusal is final
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 3:
                raise
        finally:
            _last[host] = time.time()
        time.sleep(5 * attempt)


def page(url, **k):
    return fetch(url, **k).decode('utf-8', 'replace')


def plain(t):
    """HTML to text, one line per piece."""
    t = re.sub(r'(?s)<!--.*?-->|<(script|style)\b.*?</\1>', '', t)
    t = html.unescape(re.sub(r'<[^>]+>', '\n', t)).replace('\xa0', ' ')
    return re.sub(r'\s*\n\s*', '\n', t)


def sheets(b):
    """{sheet name: rows} of an xlsx or xls file."""
    if b[:2] == b'PK':
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(b), data_only=True, read_only=False)
        return {s.title: [list(r) for r in s.iter_rows(values_only=True)] for s in wb}
    need(b[:4] == b'\xd0\xcf\x11\xe0', 'not an Excel file')
    import xlrd
    wb = xlrd.open_workbook(file_contents=b)
    return {s.name: [s.row_values(i) for i in range(s.nrows)] for s in wb.sheets()}


def pdf_pages(b):
    import pypdf
    need(b[:4] == b'%PDF', 'not a PDF')
    return [p.extract_text() or '' for p in pypdf.PdfReader(io.BytesIO(b)).pages]


# ---------- periods and results ----------

def nxt(step, p):
    if step == 'day':
        return (date.fromisoformat(p) + timedelta(1)).isoformat()
    if step == 'month':
        y, m = int(p[:4]), int(p[5:])
        return f'{y + m // 12}-{m % 12 + 1:02d}'
    y, q = int(p[:4]), int(p[6:])
    return f'{y + q // 4}-Q{q % 4 + 1}'


def unpack(old):
    """The last result as {period: {name: value}}; load is kept under 'load'."""
    out = {}
    if not old:
        return out
    p = old['first']
    names = dict(old['series'], **({'load': old['load']} if old.get('load') else {}))
    for i in range(max(len(v) for v in names.values())):
        row = {k: v[i] for k, v in names.items() if v[i] is not None}
        if row:
            out[p] = row
        p = nxt(old['step'], p)
    return out


def pack(step, data, source, load_is=None, **extra):
    data = {p: r for p, r in data.items() if any(k != 'load' for k in r) or r}
    need(data, 'no figures at all')
    ps, p = [], min(data)
    while p <= max(data):
        ps.append(p)
        p = nxt(step, p)
    fuels = sorted({k for r in data.values() for k in r if k != 'load'})
    for p, r in data.items():
        for k, v in r.items():
            need(isinstance(v, (int, float)) and v >= 0, f'{p} {k}: {v}')
    col = lambda k: [None if data.get(p, {}).get(k) is None else round(data[p][k], 1) for p in ps]
    load = col('load') if any('load' in r for r in data.values()) else None
    return {'step': step, 'first': ps[0], 'unit': 'MW' if step == 'day' else 'MWh',
            'series': {k: col(k) for k in fuels}, 'load': load, 'load_is': load_is if load else None,
            'source': source, **extra}


def adds_up(p, row, total, what='fuels'):
    """True when the parts are within 1% of the source's own total."""
    s = sum(row.values())
    if total > 0 and abs(s - total) <= 0.01 * total:
        return True
    print(f'   {p}: left out, {what} add up to {s:,.1f} but the source says {total:,.1f}')
    return False


def from_year_to_date(year, cum):
    """{month: {name: cumulative}} -> {'YYYY-MM': {name: month}}; needs the month before."""
    out = {}
    for m, now in cum.items():
        before = {k: 0 for k in now} if m == 1 else cum.get(m - 1)
        if not before or set(before) != set(now):
            continue
        row = {k: now[k] - before[k] for k in now}
        down = {k: round(v) for k, v in row.items() if v < -0.5}
        if down:
            # a plant type that stood still can fall by a hair after a correction: only that fuel is left empty
            small = -sum(down.values()) < 0.001 * sum(v for v in row.values() if v > 0)
            print(f'   {year}-{m:02d}: {"these fuels" if small else "month"} left out, the year-to-date figure went down', down)
            if not small:
                continue
        out[f'{year}-{m:02d}'] = {k: max(v, 0) for k, v in row.items() if k not in down}
    return out


# ---------- Singapore ----------

def sg(old, full):
    d = json.loads(fetch('https://tablebuilder.singstat.gov.sg/api/table/tabledata/M890831?limit=3000'))['Data']
    need(d['title'] == 'Electricity Generation, Monthly' and len(d['row']) == 1, 'SingStat table changed')
    r = d['row'][0]
    need(r['rowText'] == 'Electricity Generation' and r['uoM'] == 'Gigawatt Hours', 'SingStat row or unit changed')
    mon = {m: i for i, m in enumerate(calendar.month_abbr) if m}
    out = {}
    for c in r['columns']:
        y, m = c['key'].split()
        if re.fullmatch(r'[\d.]+', c['value'] or ''):
            out[f'{y}-{mon[m]:02d}'] = {'total': float(c['value']) * 1000}
    need(len(out) >= 620, 'SingStat: history is shorter than before')
    return pack('month', out, {
        'name': 'Singapore Department of Statistics (data: Energy Market Authority)',
        'url': 'https://tablebuilder.singstat.gov.sg/table/TS/M890831',
        'licence': 'Singapore Open Data Licence', 'terms': 'https://www.singstat.gov.sg/terms-of-use',
        'caveat': 'Gross generation; solar is included from January 2016.'})


# ---------- Kazakhstan ----------

KZ_MONTHS = ['January'] + ['January-' + m for m in list(calendar.month_name)[2:]]


def kz_file(year, b):
    rows = next((r for r in sheets(b).values() if any('Electric power' in str(c) for x in r for c in x)), None)
    need(rows, f'KZ {year}: no electricity table')
    title = ' '.join(str(c) for r in rows[:4] for c in r if c)
    need(str(year) in title, f'KZ {year}: the file is about another year: {title[:90]}')
    i = next(i for i, r in enumerate(rows) if any('Electric power' in str(c) for c in r))
    label = next(str(c) for c in rows[i] if 'Electric power' in str(c))
    need(re.search(r'thsd\.?\s*kWh', label), f'KZ {year}: unit changed: {label}')
    head = next((r for r in reversed(rows[:i + 1]) if any(str(c).strip() == 'January' for c in r)), None)
    need(head, f'KZ {year}: no month headings')
    cols = {re.sub(r'\s+', '', str(c)): j for j, c in enumerate(head) if c}
    nat = rows[i + 1]
    need('Republic of Kazakhstan' in str(nat[0]), f'KZ {year}: national row moved')
    cum = {}
    for m, name in enumerate(KZ_MONTHS, 1):
        need(name in cols, f'KZ {year}: heading {name} missing')
        v = nat[cols[name]]
        if isinstance(v, (int, float)) and v > 0:
            cum[m] = {'total': float(v)}          # thousand kWh = MWh
    need(cum, f'KZ {year}: empty')
    return cum


def kz(old, full):
    base = 'https://stat.gov.kz'
    url = base + '/en/industries/business-statistics/stat-industrial-production/dynamic-tables/'
    t = page(url)
    files, pos = {}, 0
    for m in re.finditer(r'href="(/api/iblock/element/\d+/file/en/)"', t):
        name = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', t[pos:m.start()])))
        pos = m.end()
        x = re.search(r'Output of basic industrial products in the Republic of Kazakhstan \(January[^)]*?(\d{4})\s*\)\s*\(D\)', name)
        if x:
            files[int(x.group(1))] = base + m.group(1)
    need(files and max(files) >= TODAY.year - 1, 'KZ: list of files changed')
    out = {} if full else unpack(old)
    years = sorted(files)
    for y in years if full or not out else years[-2:]:
        got = from_year_to_date(y, kz_file(y, fetch(files[y])))
        for p in [p for p in out if p.startswith(str(y))]:
            del out[p]
        out.update(got)
    return pack('month', out, {
        'name': 'Bureau of National Statistics of Kazakhstan', 'url': url,
        'licence': 'Free reuse with a reference to the source', 'terms': 'https://stat.gov.kz/en/description/',
        'caveat': 'Worked out from year-to-date figures, so later corrections can shift single months.'})


# ---------- Tajikistan ----------

TJ_MONTHS = {'january': 1, 'february': 2, 'march': 3, 'april': 4, 'may': 5, 'june': 6, 'july': 7, 'jule': 7,
             'august': 8, 'september': 9, 'october': 10, 'november': 11, 'december': 12}
RU_MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']


def tj_report(year, month, b):
    """({fuel: MWh since January this year}, {... last year}), None where the parts do not add up."""
    num = r'(\d[\d ]*(?:,\d+)?)'
    for t in pdf_pages(b):
        t = re.sub(r'\s+', ' ', t.lower())
        i = t.find('производство электроэнергии и теплоэнергии')
        m = i >= 0 and re.search(r'производство электроэнергии, ?млн\. ?квт\.? ?-?ч\.? ' + num + ' ' + num, t[i:])
        if not m:
            continue
        head, body = t[i:i + m.start()], t[i + m.start():]
        need(re.search(rf'{year - 1} ?г.*{year} ?г', head) and RU_MONTHS[month - 1] in head,
             f'TJ {year}-{month}: the table is about another period: {head[:160]}')
        cols = [{}, {}]
        for fuel, word in (('thermal', 'тепловыми'), ('hydro', 'гидроэлектростанциями'), ('solar', 'солнечными')):
            x = re.search(word + ' ' + num + ' ' + num, body[:700])
            need(x, f'TJ {year}-{month}: no {word}')
            for c, g in zip(cols, x.groups()):
                c[fuel] = float(g.replace(' ', '').replace(',', '.')) * 1000
        tot = [float(g.replace(' ', '').replace(',', '.')) * 1000 for g in m.groups()]
        ok = [c if adds_up(f'{y} January to month {month}, report of {year}', c, s) else None
              for y, c, s in zip((year - 1, year), cols, tot)]
        return ok[1], ok[0]
    raise Changed(f'TJ {year}-{month}: no electricity table in the report')


def tj(old, full):
    url = 'https://www.stat.tj/en/electronic-versions-of-publications-archive/'
    t, files = page(url), {}
    for h, x in re.findall(r'(?s)<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', t):
        x = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', x))).lower()
        m = re.search(r'socio-economic situation of the republic of tajikistan (?:in )?(january.*?)(20\d\d)', x)
        if m:
            words = [TJ_MONTHS[w] for w in re.findall(r'[a-z]+', m.group(1)) if w in TJ_MONTHS]
            files.setdefault((int(m.group(2)), words[-1]), urllib.parse.urljoin(url, html.unescape(h)))
    need(len(files) >= 12, 'TJ: list of reports changed')
    keep = (old or {}).get('reports', {}) if not full else {}
    order = sorted(files)
    for k in order if full or not keep else [k for k in order if '%d-%02d' % k not in keep or k in order[-2:]]:
        try:
            keep['%d-%02d' % k] = tj_report(*k, fetch(files[k]))
        except Changed as e:
            if k in order[-2:]:
                raise
            print('   left out:', e)
    out = {}
    for y in sorted({int(k[:4]) for k in keep} | {int(k[:4]) - 1 for k in keep}):
        own = {int(k[5:]): v[0] for k, v in keep.items() if int(k[:4]) == y and v[0]}
        later = {int(k[5:]): v[1] for k, v in keep.items() if int(k[:4]) == y + 1 and v[1]}
        # months always come from two reports of the same year; the newer, revised ones win
        out.update(from_year_to_date(y, own))
        out.update(from_year_to_date(y, later))
    return pack('month', out, {
        'name': 'Agency on Statistics under the President of the Republic of Tajikistan', 'url': url,
        'licence': 'CC BY 4.0', 'terms': 'https://creativecommons.org/licenses/by/4.0/',
        'caveat': 'Worked out from year-to-date reports; months touched by a misprinted report are left out.'}, reports=keep)


# ---------- Malaysia ----------

def my(old, full):
    out = {}
    for name, col in (('electricity_supply', 'supply'), ('electricity_consumption', 'consumption')):
        rows = list(csv.DictReader(io.StringIO(page(f'https://storage.data.gov.my/energy/{name}.csv'))))
        need(rows and {'date', 'sector', col} <= set(rows[0]), f'MY: {name} changed')
        for r in rows:
            if r[col]:
                out.setdefault(r['date'][:7], {})[col + ':' + r['sector']] = float(r[col]) * 1000   # GWh
    res = {}
    for p, r in out.items():
        need('supply:local' in r and 'consumption:total' in r, f'MY {p}: sector names changed')
        if not adds_up(p, {'local': r['supply:local'], 'imports': r.get('supply:imports', 0)}, r['supply:total'], 'supply parts'):
            continue
        res[p] = {'total': r['supply:local'], 'load': r['consumption:total'] - r.get('consumption:exports', 0)}
    need(any(5e6 < r['total'] < 5e7 for r in res.values()), 'MY: unit changed')
    return pack('month', res, {
        'name': 'data.gov.my (Department of Statistics Malaysia, Energy Commission)',
        'url': 'https://data.gov.my/data-catalogue/electricity_supply', 'licence': 'CC BY 4.0',
        'terms': 'https://creativecommons.org/licenses/by/4.0/', 'caveat': 'The last six months are provisional.'},
        'electricity used in the country, grid losses included, exports left out')


# ---------- Brunei ----------

def bn(old, full):
    url = 'https://www.deps.gov.bn/edata-library/'
    m = re.search(r'https://www\.deps\.gov\.bn/[^"\s]*Quarterly-Production-and-Consumption-of-Electricity[^"\s]*\.xlsx', page(url))
    need(m, 'BN: file not on the page')
    rows = sheets(fetch(m.group(0)))['Data']
    i = next((i for i, r in enumerate(rows) if [c for c in r if c][:4] == ['Q1', 'Q2', 'Q3', 'Q4']), None)
    need(i, 'BN: no quarter headings')
    find = lambda s: next((r for r in rows if str(r[0]).strip() == s), None)
    gen, use = find('Production (GWh)'), find('Consumption (GWh)')
    parts = [find(s) for s in ('Residential', 'Government', 'Commercial', 'Others')]
    need(gen and use and all(parts), 'BN: rows or units changed')
    out, year = {}, None
    for j in range(1, len(rows[i])):
        year = rows[i - 1][j] or year
        if rows[i][j] not in ('Q1', 'Q2', 'Q3', 'Q4') or not isinstance(gen[j], (int, float)):
            continue
        p = f'{int(year)}-{rows[i][j]}'
        need(p not in out, f'BN: {p} twice')
        out[p] = {'total': gen[j] * 1000}
        if isinstance(use[j], (int, float)) and adds_up(p, {k: r[j] for k, r in enumerate(parts)}, use[j], 'consumer groups'):
            out[p]['load'] = use[j] * 1000
    return pack('quarter', out, {
        'name': 'Department of Economic Planning and Statistics, Brunei (data: Department of Energy)', 'url': url,
        'licence': 'Free use with the source cited', 'terms': 'https://www.deps.gov.bn/terms-of-use/', 'caveat': None},
        'electricity used by customers, grid losses not included')


# ---------- Pakistan ----------

PK_FUELS = {'hydel': 'hydro', 'coallocal': 'coal', 'coalimported': 'coal', 'hsd': 'oil', 'rfo': 'oil', 'fo': 'oil',
            'gas': 'gas', 'rlng': 'gas', 'nuclear': 'nuclear', 'import': 'import', 'importfromiran': 'import',
            'wind': 'wind', 'windpower': 'wind', 'solar': 'solar', 'bagasse': 'biomass', 'mixed': 'other'}
PK_KEYS = [{'hydel'}, {'coallocal'}, {'coalimported'}, {'hsd'}, {'rfo', 'fo'}, {'gas'}, {'rlng'}, {'nuclear'},
           {'import', 'importfromiran'}, {'wind', 'windpower'}, {'solar'}, {'bagasse'}, {'mixed'}]


def pk_month(where, pairs, total):
    """pairs: (label, kWh) of the summary table."""
    seen = {re.sub(r'[^a-z]', '', k.lower()): v for k, v in pairs}
    need(len(seen) == len(pairs) == 13 and all(len(s & set(seen)) == 1 for s in PK_KEYS), f'PK {where}: fuels changed: {list(seen)}')
    need(total and 3e9 < total < 3e10, f'PK {where}: unit changed, total {total}')
    row = {}
    for k, v in seen.items():
        row[PK_FUELS[k]] = row.get(PK_FUELS[k], 0) + float(v or 0) / 1000
    if not adds_up(where, row, total / 1000):
        return None
    row.pop('import')
    if not row['other']:
        row.pop('other')
    return row


def pk_name(text):
    m = re.search(r'for the month of\s+([a-z]+)\s*,?\s*(20\d\d)', text, re.I)
    need(m and m.group(1).title() in calendar.month_name, f'PK: no month in {text[:80]!r}')
    return f'{m.group(2)}-{list(calendar.month_name).index(m.group(1).title()):02d}'


def pk_excel(b):
    out = {}
    for name, rows in sheets(b).items():
        head = ' '.join(str(c) for r in rows[:6] for c in r if c)
        if 'for the month of' not in head.lower():
            print(f'   PK: sheet {name!r} skipped, no month in its heading')
            continue
        p = pk_name(head)
        i = next((i for i, r in enumerate(rows) if any(str(c).strip() == 'Summary' for c in r)), None)
        need(i, f'PK {p}: no summary')
        above = rows[:i + 4]
        ecol = {j for r in above for j, c in enumerate(r) if re.match(r'\s*energy\s*(units\s*\(kwh\)|kwh)', str(c), re.I)}
        need(len(ecol) == 1, f'PK {p}: energy column not clear: {ecol}')
        e = ecol.pop()
        pairs, total = [], None
        for r in rows[i + 1:]:
            label = next((str(c).strip() for c in r[:e] if isinstance(c, str) and c.strip()), '')
            if re.match(r'(grand )?totals for the month', label, re.I):
                total = r[e]
                break
            if label and label != 'Fuel Type':
                pairs.append((label, r[e]))
        need(p not in out, f'PK {p}: twice in one file')
        out[p] = pk_month(p, pairs, total)
    return out


def pk_pdf(b, p):
    """The monthly PDF. Its summary rows come without their names, so every row is checked against the named totals."""
    t = re.sub(r'[ \t]+', ' ', '\n'.join(pdf_pages(b)))
    need(pk_name(re.search(r'(?i)for the month of[^\n]*', t).group(0)) == p, f'PK {p}: the file is about another month')
    m = re.search(r'\nEnergy Units \(kWh\) Fuel Charges[^\n]*\n((?:[\d,()-][^\n]*\n){13})Grand Totals for the month ([\d,]+) ', t)
    need(m, f'PK {p}: no summary')
    num = lambda x: 0 if x == '-' else int(x.replace(',', ''))
    names = ['Hydel', 'Coal-Local', 'Coal-Imported', 'HSD', 'RFO', 'Gas', 'RLNG', 'Nuclear', 'Import', 'Wind', 'Solar', 'Bagasse', 'Mixed']
    val = dict(zip(names, (num(r.split()[0]) for r in m.group(1).strip().split('\n'))))
    tot = {k: num(v) for k, v in re.findall(r'(?m)^([A-Z][A-Za-z/ -]*?) - Total [\d,]+ (-|[\d,]+)(?: |$)', t)}
    for k in ('Hydel', 'Coal-Local', 'Coal-Imported', 'Gas', 'Nuclear', 'Wind', 'Solar', 'Bagasse'):
        need(abs(val[k] - tot.get(k, -9)) <= 5, f'PK {p}: {k} differs from its own total')
    need(abs(val['HSD'] + val['RLNG'] + val['RFO'] + val['Import'] + val['Mixed'] - tot['RLNG / HSD'] - tot['RFO']
             - tot['Mixed Fuel / Miscellenous']) <= 5, f'PK {p}: RLNG, HSD and RFO differ from their totals')
    x = re.search(r'\bImport (?:[\d,]+ )?(-|[\d,]+) ', t)
    need(x and abs(num(x.group(1)) - val['Import']) <= 5, f'PK {p}: import row moved')
    return pk_month(p, list(val.items()), num(m.group(2)))


def pk(old, full):
    base = 'https://www.cppa.gov.pk'
    url = base + '/downloads/xwdiscos-energy-purchase-data'
    ids = sorted({int(x) for x in re.findall(r'xwdiscos-energy-purchase-data/(\d+)', page(url))})
    need(ids, 'PK: list of years changed')
    out = {} if full else unpack(old)
    books, pdfs = [], {}
    for n in ids if full or not out else ids[-1:]:
        for h, x in re.findall(r'(?s)<a[^>]+href="([^"]+\.(?:xlsx|pdf))"[^>]*>(.*?)</a>', page(f'{url}/{n}')):
            x = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', x)))
            if 'nergy Purchase Data' not in x:
                continue
            h = urllib.parse.urljoin(base, h)
            m = re.search(r'-\s*([A-Z][a-z]+) (20\d\d)\.pdf', x)
            if h.endswith('.xlsx'):
                books.append((x, h))
            elif m and m.group(1) in calendar.month_name:
                pdfs[f'{m.group(2)}-{list(calendar.month_name).index(m.group(1)):02d}'] = h
    need(books or pdfs, 'PK: no files found')
    done = set((old or {}).get('books', [])) if not full else set()
    fresh, have = {}, set()
    for x, h in books:
        if h not in done:
            got = pk_excel(fetch(h))
            print(f'   {x.strip()}: {min(got)} to {max(got)}')
            fresh.update(got)
            done.add(h)
    for p, h in sorted(pdfs.items()):
        if p not in fresh and (p not in out or p == max(pdfs)):
            fresh[p] = pk_pdf(fetch(h), p)
    for p, r in fresh.items():
        out.pop(p, None)
        if r:
            out[p] = r
    return pack('month', out, {
        'name': 'Central Power Purchasing Agency (CPPA-G), Pakistan', 'url': url,
        'licence': 'All rights reserved', 'terms': None,
        'caveat': "Electricity bought for the national grid; K-Electric's own plants in Karachi and rooftop solar are not included."},
        books=sorted(done))


# ---------- Vietnam, EVN ----------

EVN = 'https://www.evn.com.vn'
VN_SOURCE = {'name': 'Vietnam Electricity (EVN)', 'licence': 'Source must be named', 'terms': None}


def evn_form(t, target):
    f = {}
    for m in re.findall(r'<input[^>]+type="hidden"[^>]*>', t):
        n, v = re.search(r'name="([^"]+)"', m), re.search(r'value="([^"]*)"', m)
        if n:
            f[html.unescape(n.group(1))] = html.unescape(v.group(1)) if v else ''
    f.update(__EVENTTARGET=html.unescape(target), __EVENTARGUMENT='')
    return urllib.parse.urlencode(f).encode()


def evn_list(url):
    """The news list page by page, using the page's own 'more' and page-number buttons: {address: title}.
    EVN's list only opens its first five pages properly, so it stops there."""
    t, n = page(url), 1
    while True:
        need('cssNewsTab' in t, 'EVN: list page changed')
        yield {html.unescape(h): re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', x))).strip()
               for h, x in re.findall(r'(?s)<a[^>]*href="(/d/[^"]*-\d+)"[^>]*>(.*?)</a>', t[:t.find('cssNewsTab')])
               if re.sub(r'<[^>]+>|\s', '', x)}
        n += 1
        if n == 2:
            m = re.search(r'__doPostBack\(&#39;([^&]*lbtXemThem)&#39;', t)
        elif n == 3:
            second = t                                    # its buttons lead to pages 1 to 5
        if n > 2:
            m = re.search(r'__doPostBack\(&#39;([^&]*lnkPaging)&#39;,&#39;&#39;\)">\s*%d\s*</a>' % n, second)
        if not m:
            return
        t = page(url, data=evn_form(t if n == 2 else second, m.group(1)))


def vn_num(s):
    return float(s.replace('.', '').replace(',', '.'))


VN_ROWS = {'thủy điện': 'hydro', 'nhiệt điện than': 'coal', 'tuabin khí': 'gas', 'nhiệt điện dầu': 'oil', 'điện gió': 'wind',
           'đmt trang trại': 'solar', 'đmt mái nhà (ước tính thương phẩm)': '_roof_sold',
           'đmt mái nhà (ước tính đầu cực)': '_roof_made', 'nhập khẩu điện': '_import', 'khác': 'other'}


def vn_day(day, t):
    t = plain(t).replace('Thuỷ', 'Thủy')
    d, m, y = day.day, day.month, day.year
    i = [x.start() for x in re.finditer(rf'Thông tin chung về vận hành hệ thống điện Quốc gia ngày 0?{d}/0?{m}/{y}', t)]
    need(i, f'VN {day}: the page is about another day')
    t = t[i[0]:]
    j = t.find('Cơ cấu sản lượng')
    need(j > 0, f'VN {day}: no table by source')
    tot = [vn_num(x) for x in re.findall(r'Sản lượng điện sản xuất và nhập khẩu\s*:?\s*([\d.,]+)\s*triệu kWh', t[:j])]
    body = re.split(r'CÔNG SUẤT HUY ĐỘNG|Công suất huy động', t[j:j + 2500])[0]
    val = {}
    for label, v in re.findall(r'-\s*([^\n]+?)\s*:?\s*([\d.,]+)\s*triệu kWh', body):
        k = re.sub(r'\s+', ' ', label.lower()).strip()
        k = 'khác' if k.startswith('khác') else 'tuabin khí' if re.match(r'tua ?bin khí', k) else k
        need(k in VN_ROWS and VN_ROWS[k] not in val, f'VN {day}: unknown source {label!r}')
        val[VN_ROWS[k]] = vn_num(v)
    need(tot and {'hydro', 'coal', 'gas', 'wind', 'solar', '_import'} <= set(val), f'VN {day}: incomplete table {val}')
    roof = {k: val.pop(k) for k in ('_roof_sold', '_roof_made') if k in val}
    s = sum(val.values())
    fit = [(r, x) for r in roof.values() for x in tot if abs(s + r - x) <= 0.01 * x] or [(0, x) for x in tot if not roof and abs(s - x) <= 0.01 * x]
    if not fit:
        print(f'   {day}: left out, sources add up to {s:.1f} plus rooftop {roof}, EVN says {tot}')
        return None
    need(200 < s < 3000, f'VN {day}: unit changed')
    row = {k: v * 1000 / 24 for k, v in val.items() if k != '_import'}      # million kWh a day -> average MW
    row['load'] = s * 1000 / 24
    return row


def vn_daily(old, full):
    url = EVN + '/vi-VN/news-l/Thong-tin-chung-60-2015'
    out = unpack(old)
    skip, left, k = set((old or {}).get('unreadable', [])), FULL_LIMIT, 0
    for items in evn_list(url):
        k, left = k + 1, left - 1
        days = {}
        for h in items:
            m = re.search(r'ngay-(\d{1,2})(\d{1,2})(20\d\d)-60-2015-\d+$', h)
            x = re.search(r'ngày\s*(\d+)/(\d+)/(20\d\d)', items[h])
            if x:
                days[date(int(x.group(3)), int(x.group(2)), int(x.group(1))).isoformat()] = h
        need(days or k > 1, 'VN: list of days changed')
        new = [d for d in sorted(days, reverse=True) if (d not in out and d not in skip) or (not full and d in sorted(days)[-2:])]
        for d in new:
            if left <= 0:
                break
            left -= 1
            try:
                r = vn_day(date.fromisoformat(d), page(EVN + days[d]))
            except Changed as e:
                if d == max(days) and k == 1:
                    raise
                print('   left out:', e)
                r = None
            out.pop(d, None)
            if r:
                out[d] = r
            else:
                skip.add(d)
        if left <= 0 or (not full and (len(new) < len(days) or k >= 3)):
            break
    while full and left >= 2:                            # older days, one by one, through EVN's own search box
        d = date.fromisoformat(min(set(out) | skip)) - timedelta(1)
        left -= 2
        t = page(EVN + '/vi-VN/tim-kiem?textSearch=' + urllib.parse.quote(
            f'vận hành hệ thống điện Quốc gia ngày {d.day:02d}/{d.month:02d}/{d.year}'))
        m = re.search(rf'href="(/d/[^"]*ngay-0?{d.day}0?{d.month}{d.year}-60-2015-\d+)"', t)
        r = None
        try:
            need(m, f'VN {d}: not found by the search')
            r = vn_day(d, page(EVN + m.group(1)))
        except Changed as e:
            print('   left out:', e)
        if r:
            out[d.isoformat()] = r
        else:
            skip.add(d.isoformat())
    return pack('day', out, dict(VN_SOURCE, url=url,
                caveat="Rooftop solar is left out because EVN only estimates it; gas includes some diesel."),
                'electricity from grid power plants plus imports, rooftop solar left out', unreadable=sorted(skip))


# ---------- Myanmar ----------

MM = 'https://www.moep.gov.mm/ignite/'
MM_DIGITS = str.maketrans('၀၁၂၃၄၅၆၇၈၉', '0123456789')


def mm_item(n):
    """(day, average MW) of one news item, or None when it is about something else."""
    try:
        t = page(f'{MM}contentView/{n}')
    except urllib.error.HTTPError as e:
        if e.code in (404, 500):
            return None
        raise
    t = re.sub(r'(?s)<marquee.*?</marquee>', ' ', t)
    t = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', t)).translate(MM_DIGITS)
    i = t.find('Total visitors')
    need(i > 0, 'MM: page layout changed')
    t = t[i:i + 900]
    t = re.sub(r'(?<=[\d.(])ဝ(?=[\d.)])', '0', t)                 # the letter wa typed for the digit zero
    if 'ထုတ်လုပ်' not in t or 'မဂ္ဂါဝပ်နာရီ' not in t:
        return None
    d = re.search(r'\(\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(20\d\d)\s*\)', t)
    v = re.search(r'\(\s*([\d,]+(?:\.\d+)?)\s*\)\s*မဂ္ဂါဝပ်နာရီ', t)
    posted = re.search(r'(\d{1,2})-([A-Z][a-z]{2})-(20\d\d)', t)
    if not (d and v and posted):
        print(f'   item {n}: not readable: {t[:160]}')
        return None
    try:
        day = date(int(d.group(3)), int(d.group(2)), int(d.group(1)))
        put = date(int(posted.group(3)), list(calendar.month_abbr).index(posted.group(2)), int(posted.group(1)))
    except ValueError:
        print(f'   item {n}: impossible date')
        return None
    mwh = float(v.group(1).replace(',', ''))
    if not 0 <= (put - day).days <= 7 or not 20_000 < mwh < 120_000:
        print(f'   item {n}: left out, day {day}, posted {put}, {mwh} MWh')
        return None
    return day.isoformat(), mwh / 24


def mm(old, full):
    out, st = unpack(old), dict((old or {}).get('items', {}))
    url = MM + 'page/12'
    newest = max(int(x) for x in re.findall(r'contentView/(\d+)', page(url)))
    todo = list(range(newest, st.get('newest', newest - (FULL_LIMIT if full else 8)), -1))[:FULL_LIMIT]
    if full and st:                                   # a later --full goes further back
        todo += list(range(st['oldest'] - 1, max(0, st['oldest'] - 1 - FULL_LIMIT + len(todo)), -1))
    clash = {}
    for n in todo:
        r = mm_item(n)
        if r:
            if r[0] in clash and abs(clash[r[0]] - r[1]) > 0.05:
                print(f'   {r[0]}: two different figures, {clash[r[0]] * 24:.1f} and {r[1] * 24:.1f} MWh, left out')
                out.pop(r[0], None)
                continue
            clash[r[0]] = r[1]
            out[r[0]] = {'total': r[1]}
    st = {'newest': newest, 'oldest': min(todo + [st.get('oldest', newest)])}
    return pack('day', out, {
        'name': 'Ministry of Electric Power, Myanmar', 'url': 'https://www.moep.gov.mm/',
        'licence': 'No reuse terms found', 'terms': None,
        'caveat': 'Read from daily news items; days without an item stay empty.'}, items=st)


# ---------- Bhutan ----------

def bt(old, full):
    out = {} if full else unpack(old)
    y, m = (2023, 6) if full or not out else ((TODAY - timedelta(35)).year, (TODAY - timedelta(35)).month)
    while (y, m) <= (TODAY.year, TODAY.month):
        d = json.loads(fetch(f'https://bpso.bt/publicdata/energy_data/generation_mwh/{y}-{m:02d}-01', headers={'X-Requested-With': 'XMLHttpRequest'}))
        need(d['title'] == 'Daily Total Electricity Generation in Bhutan (MWh)' and d['unit'] == 'MWh', 'BT: table changed')
        for r in d['data']:
            p, v = r['r_date'], float(r['r_data'] or 0)
            if p[:7] == nxt('month', f'{y}-{m:02d}') and p[8:] <= '03':
                continue                             # the site always counts 31 days; those days come with their own month
            need(p.startswith(f'{y}-{m:02d}'), f'BT: {p} in month {y}-{m}')
            out.pop(p, None)
            if v > 0 and p < TODAY.isoformat():
                out[p] = {'total': v / 24}
        y, m = y + m // 12, m % 12 + 1
    # hydro changes slowly here: a single day far from both neighbours is a typing slip at the source, left out
    v = lambda d, n: out.get((date.fromisoformat(d) + timedelta(n)).isoformat(), {}).get('total')
    for p in sorted(out):
        a, b, c = v(p, -1), out[p]['total'], v(p, 1)
        near = [x for x in (a, c) if x]
        if near and (all(b > 3 * x for x in near) or all(3 * b < x for x in near)) and (len(near) == 2 or b < 200):
            print(f'   {p}: left out, {b * 24:,.0f} MWh against {", ".join(f"{x * 24:,.0f}" for x in near)} on the days beside it')
            del out[p]
    return pack('day', out, {
        'name': 'Bhutan Power System Operator', 'url': 'https://bpso.bt/',
        'licence': 'All rights reserved', 'terms': None,
        'caveat': 'Several months in 2025 and 2026 are missing at the source.'})


READERS = {'SG': sg, 'KZ': kz, 'TJ': tj, 'MY': my, 'BN': bn, 'PK': pk, 'VN': vn_daily, 'MM': mm, 'BT': bt}


# ---------- check and run ----------

def look(r):
    names = dict(r['series'], **({'load': r['load']} if r['load'] else {}))
    n = {len(v) for v in names.values()}
    need(len(n) == 1, 'lists of different length')
    n, ps, p = n.pop(), [], r['first']
    for _ in range(n):
        ps.append(p)
        p = nxt(r['step'], p)
    gen = [sum(v[i] for v in r['series'].values() if v[i] is not None) if any(v[i] is not None for v in r['series'].values()) else None for i in range(n)]
    gaps = [p for p, g in zip(ps, gen) if g is None]
    show = lambda i: {k: v[i] for k, v in names.items() if v[i] is not None}
    print(f"   {ps[0]} to {ps[-1]}, {n - len(gaps)} of {n} periods, newest {show(n - 1)}")
    if gaps:
        print(f"   {len(gaps)} empty: {', '.join(gaps[:14])}{' ...' if len(gaps) > 14 else ''}")
    for k, v in dict(names, all=gen).items():
        big = max((x for x in v if x is not None), default=0)
        for i in range(1, n - 1):
            a, b, c = v[i - 1], v[i], v[i + 1]
            if None not in (a, b, c) and max(a, b, c) > 0.05 * big and ((b > 3 * a and b > 3 * c) or (3 * b < a and 3 * b < c)):
                print(f'   suspicious: {ps[i]} {k} {a} / {b} / {c}')


def main():
    global requests
    full, want = '--full' in sys.argv, [a for a in sys.argv[1:] if a[:2] != '--'] or list(READERS)
    os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
    bad = 0
    for c in want:
        f, requests = os.path.join(HERE, 'out', c + '.json'), 0
        try:
            old = None
            if os.path.exists(f):
                with open(f, encoding='utf-8') as h:
                    old = json.load(h)
            print(c, flush=True)
            r = READERS[c](old, full)
            look(r)
            with open(f + '.new', 'w', encoding='utf-8') as h:
                json.dump(r, h, ensure_ascii=False)
            os.replace(f + '.new', f)
        except Exception as e:                       # one failing country never stops the rest
            bad += 1
            print(f'   FAILED, last result kept: {type(e).__name__}: {e}')
        print(f'   {requests} requests', flush=True)
    return 1 if bad == len(want) else 0


if __name__ == '__main__':
    sys.exit(main())
