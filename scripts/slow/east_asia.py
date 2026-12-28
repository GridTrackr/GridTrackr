"""Readers for East Asia, Oman and Armenia: JP KR HK CN MO OM AM.

python -X utf8 east_asia.py [--full] [JP HK ...]   ->  out/JP.json etc.

Not here on purpose: Qatar (data.gov.qa closes /api/ and dataset downloads to programs in its
robots.txt), Jordan (terms bar resale), Azerbaijan (irregular news text).
Needs pypdf (AM) and openpyxl (OM).
"""
import csv, html, http.cookiejar, io, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser

UA = 'GridTrackr/0.1 (+https://gridtrackr.com)'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
FUELS = ('nuclear lignite coal gas oil thermal biomass hydro pumped_storage wind_onshore wind_offshore wind '
         'solar geothermal storage waste oil_shale renewable other total').split()
requests = 0


def say(*a):
    print('   ', *a, flush=True)


def fetch(url, data=None, headers=None, opener=None, stream=False, tries=3):
    """One polite request: a second apart, three tries on network trouble, never on a refusal."""
    global requests
    for n in range(tries):
        time.sleep(1 if n == 0 else 15 * n)
        requests += 1
        try:
            r = (opener.open if opener else urllib.request.urlopen)(
                urllib.request.Request(url, data, {'User-Agent': UA, **(headers or {})}), timeout=120)
            return r if stream else r.read()
        except urllib.error.HTTPError as e:
            if e.code < 500 or n == tries - 1:
                raise
        except (urllib.error.URLError, OSError):
            if n == tries - 1:
                raise


# ---------- periods, merging and checks ----------

def following(p):
    if len(p) == 7:
        y, m = int(p[:4]), int(p[5:])
        return '%d-%02d' % (y + m // 12, m % 12 + 1)
    return str(date.fromisoformat(p) + timedelta(1))


def before(p):
    if len(p) == 7:
        y, m = int(p[:4]), int(p[5:])
        return '%d-%02d' % (y - (m == 1), (m + 10) % 12 + 1)
    return str(date.fromisoformat(p) - timedelta(1))


def unpack(old):
    """The last result as {period: {fuel: value}} and {period: load}."""
    gen, load = {}, {}
    if old:
        p, n = old['first'], max([len(v) for v in old['series'].values()] + [len(old['load'] or [])])
        for i in range(n):
            gen[p] = {f: v[i] for f, v in old['series'].items() if v[i] is not None}
            if old['load'] and old['load'][i] is not None:
                load[p] = old['load'][i]
            p = following(p)
    return {p: g for p, g in gen.items() if g}, load


def build(step, gen, load, load_is, source, old=None):
    """Merge into the old result, line up all lists from the first period on, look for odd jumps."""
    g0, l0 = unpack(old)
    g0.update({p: g for p, g in gen.items() if g})
    l0.update({p: v for p, v in load.items() if v is not None})
    known = sorted(set(g0) | set(l0))
    if not known:
        raise ValueError('no figures at all')
    periods = [known[0]]
    while periods[-1] < known[-1]:
        periods.append(following(periods[-1]))
    fuels = [f for f in FUELS if any(f in g for g in g0.values())]
    odd = set(f for g in g0.values() for f in g) - set(FUELS)
    if odd:
        raise ValueError('unknown fuel names %s' % odd)
    if any(v < 0 for g in g0.values() for v in g.values()) or any(v < 0 for v in l0.values()):
        raise ValueError('negative figure')
    if any('total' in g and len(g) > 1 for g in g0.values()):
        raise ValueError('total next to fuels')
    for name, line in (('generation', {p: sum(g.values()) for p, g in g0.items()}), ('load', l0)):
        for p in periods:
            near = [line[q] for q in (before(p), following(p)) if q in line]
            if p in line and near and any(line[p] > 3 * v or line[p] < v / 3 for v in near):
                say('SUSPICIOUS', name, p, round(line[p], 1), 'neighbours', [round(v, 1) for v in near])
    r = lambda v: None if v is None else round(v, 1)
    return {'step': step, 'first': periods[0], 'unit': 'MW' if step == 'day' else 'MWh',
            'series': {f: [r(g0.get(p, {}).get(f)) for p in periods] for f in fuels},
            'load': [r(l0.get(p)) for p in periods] if l0 else None,
            'load_is': load_is if l0 else None, 'source': source}


def number(s):
    s = str(s).replace(',', '').replace('\xa0', '').replace(' ', '').strip()
    return float(s) if re.fullmatch(r'-?\d+(\.\d+)?', s) else None


def adds_up(parts, whole, what, limit=0.01):
    if whole and abs(sum(parts) - whole) <= limit * whole:
        return True
    say('LEFT OUT', what, 'parts', round(sum(parts), 1), 'source total', whole)
    return False


def table_rows(t):
    for r in re.findall(r'(?s)<tr.*?</tr>', t):
        yield [re.sub(r'\s+', '', html.unescape(re.sub(r'<[^>]+>', '', c)))
               for c in re.findall(r'(?s)<t[dh][^>]*>(.*?)</t[dh]>', r)]


# ---------- Japan: OCCTO, the national grid coordinator ----------

class Form(HTMLParser):
    """The fields a browser would send back from the page's form."""
    def __init__(self, text):
        super().__init__()
        self.fields, self.select = {}, None
        self.feed(text)

    def handle_starttag(self, tag, a):
        a = dict(a)
        if tag == 'input' and a.get('name') and a.get('type') not in ('radio', 'button', 'checkbox', 'submit'):
            self.fields[a['name']] = a.get('value') or ''
        elif tag == 'select':
            self.select = a.get('name')
        elif tag == 'option' and self.select:
            self.fields[self.select], self.select = a.get('value') or '', None


class Occto:
    base = 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/'

    def __init__(self):
        self.open = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        fetch(self.base + 'LOGIN_login', opener=self.open)          # start page, gives the session cookie; nobody signs in

    def screen(self, name):
        self.name, self.page = name, self.base + name + '?fwExtention.pathInfo=' + name + '&fwExtention.prgbrh=0'
        t = fetch(self.page, b'', {'Referer': self.base + 'LOGIN_login'}, self.open).decode('utf-8')
        self.fields = Form(t).fields
        if self.fields.get('fwExtention.pathInfo') != name:
            raise ValueError('OCCTO screen %s has changed' % name)

    def send(self, action, extra=None, ajax=True):
        f = {**self.fields, **(extra or {}), 'fwExtention.actionType': 'reference', 'fwExtention.actionSubType': action}
        h = {'Referer': self.page, **({'sdReqType': 'AJAX', 'X-Requested-With': 'XMLHttpRequest'} if ajax else {})}
        b = fetch(self.base + self.name, urllib.parse.urlencode(f).encode(), h, self.open)
        if not ajax:
            if b.lstrip()[:1] == b'<':
                raise ValueError('OCCTO sent a page instead of a file')
            return b.decode('cp932')
        root = json.loads(b)['root']
        if root.get('errMessage'):
            text = root['errMessage'][0]['msgFormat']
            if '存在しません' in text:
                return None                                        # "no such data"
            raise ValueError('OCCTO: ' + text)
        # what the page would write back into its form, above all requestToken and downloadKey
        for k, v in ((root.get('bizRoot') or {}).get('header') or {}).items():
            if k in self.fields and isinstance(v, dict) and v.get('value'):
                self.fields[k] = v['value']
        return root


def jp_demand(site, a, b):
    """Daily average MW of the ten areas together, whole past days only."""
    site.screen('CC01S042C')
    ask = {'tgtNngpFrom': a.strftime('%Y/%m/%d'), 'tgtNngpTo': b.strftime('%Y/%m/%d'), 'areaKbnJyuuRslt': '01'}
    if site.send('headerInput', ask) is None:
        return {}
    site.send('csv', ask)
    site.send('csvOK', ask)
    rows = list(csv.reader(io.StringIO(site.send('download', ask, ajax=False))))
    if rows[0][:2] != ['年月日', '時間帯'] or rows[0][-1] != '１０エリア計' or len(rows[0]) != 13:
        raise ValueError('OCCTO demand file has changed: %s' % rows[0])
    hours, energy = {}, {}
    for r in rows[1:]:
        if len(r) != 13:
            continue
        d = r[0].replace('/', '-')
        if re.match(r'\d\d:00', r[1]):
            hours.setdefault(d, []).append([number(x) for x in r[2:]])
        elif r[1].startswith('日電力量(MWh)'):
            energy[d] = number(r[-1])
    out = {}
    for d, h in hours.items():
        if len(h) != 24 or any(not v or v <= 0 for x in h for v in x):
            say('LEFT OUT demand', d, 'an hour or an area is missing')
        elif any(abs(sum(x[:10]) - x[10]) > 0.01 * x[10] for x in h) or \
                not adds_up([x[10] for x in h], energy.get(d), 'demand ' + d):
            say('LEFT OUT demand', d, 'the areas or hours do not add up')
        else:
            out[d] = sum(x[10] for x in h) / 24
    return out


JP_COLUMNS = {'原子力': 'nuclear', '地熱': 'geothermal', '水力': 'hydro', '火力': 'thermal', 'バイオマス': 'biomass',
              '風力実績': 'wind', '太陽光実績': 'solar', '揚水': 'pumped_storage'}
JP_KNOWN = set(JP_COLUMNS) | {'月日', '時刻', '需要', '風力抑制量', '太陽光抑制量', ''}


def jp_month(text, month):
    """One monthly file: daily averages by type, and the file's own demand. Hourly MWh = MW."""
    rows = [[c.strip() for c in r] for r in csv.reader(io.StringIO(text))]
    top = next((i for i, r in enumerate(rows) if '需要' in r), None)
    if top is None or '単位[MWh]' not in ''.join(''.join(r) for r in rows[:top]).replace('［', '[').replace('］', ']'):
        raise ValueError('%s: no header or unit' % month)
    head = rows[top]
    if set(head) - JP_KNOWN or not set(JP_COLUMNS) <= set(head):
        raise ValueError('%s: columns have changed: %s' % (month, head))
    at = {c: head.index(c) for c in head if c}
    days = {}
    for r in rows[top + 1:]:
        m = re.match(r'(\d{4})/(\d+)/(\d+)', r[0]) if r else None
        if m:
            days.setdefault('%s-%02d-%02d' % (m[1], int(m[2]), int(m[3])), []).append(r)
    gen, load, curtailed = {}, {}, {}
    for d, h in days.items():
        v = [{c: number(r[i]) for c, i in at.items() if c not in ('月日', '時刻')} for r in h]
        if d[:7] != month or len(v) != 24 or any(x[c] is None for x in v for c in list(JP_COLUMNS) + ['需要']):
            say('LEFT OUT', d, 'incomplete: %d hours' % len(v))
            continue
        demand = sum(x['需要'] for x in v)
        load[d] = demand / 24
        cut = sum((x['風力抑制量'] or 0) + (x['太陽光抑制量'] or 0) for x in v)
        curtailed[d] = (sum(x[c] for x in v for c in JP_COLUMNS), cut, demand)
        # supply including pumping (minus) must equal the file's demand
        if adds_up([x[c] for x in v for c in JP_COLUMNS], demand, d):
            gen[d] = {f: max(0, sum(max(0, x[c]) if f == 'pumped_storage' else x[c] for x in v)) / 24
                      for c, f in JP_COLUMNS.items()}
    return gen, load, curtailed


def jp(old, full):
    site, today = Occto(), (datetime.now(timezone.utc) + timedelta(hours=9)).date()
    yesterday = today - timedelta(1)
    load, gen, early = {}, {}, {}
    if full or not old:
        a = date(2024, 4, 1)
        while a <= yesterday:
            b = min(date(a.year + 1, 3, 31), yesterday)
            load.update(jp_demand(site, a, b))
            a = b + timedelta(1)
    else:
        load = jp_demand(site, yesterday - timedelta(60), yesterday)

    have = unpack(old)[0] if old and not full else {}
    site.screen('CE01S020C')
    size, start, seen, most_cut, gap = 50, 1, {}, (0,), []
    while True:
        ask = {'ktgr': '7', 'table3.dispRowNum': str(size)}
        if start > 1:
            ask.update({'table3.nextPageStartIndex': str(start), 'fwExtention.pagingTargetTable': 'table3',
                        **{'table3.' + k: str(v or '') for k, v in table.items() if k in
                           ('startIndex', 'endIndex', 'currentPage', 'totalPage', 'tableIdToken', 'pagingMode')}})
        root = site.send('pageMove' if start > 1 else 'headerInput', ask)
        table = root['bizRoot']['table']['table3']['table3']
        rows, page = table['rows'], {}
        for n, q in enumerate(rows):
            m = re.match(r'供給実績_10エリア計（(\d{4})年\s*(\d+)月', q['infNm']['value'] or '')
            if m and (q['ipanAkndInfPdfNmHdn']['value'] or '').lower().endswith('.csv'):
                page.setdefault('%s-%02d' % (m[1], int(m[2])), n)      # newest first: a corrected file wins
        for month, n in page.items():
            if month in seen or (have and len(seen) >= 2 and month + '-15' in have):
                continue
            pick = {'ktgr': '7', 'table3.dispRowNum': str(size), 'lnoHdn': str(n),
                    **{'table3.' + k: str(v or '') for k, v in table.items() if k != 'rows'},
                    **{'table3.rows[%d].%s' % (i, k): v['value'] or '' for i, q in enumerate(rows) for k, v in q.items()}}
            site.fields['downloadKey'] = site.fields['requestToken'] = ''
            site.send('fixedKeyInput', pick)
            g, l, cut = jp_month(site.send('download', {**pick, 'downloadKey': site.fields['downloadKey']}, ajax=False), month)
            seen[month] = 1
            gen.update(g)
            early.update(l)
            gap += [(abs(l[d] / load[d] - 1), d) for d in l if d in load]
            most_cut = max([most_cut] + [(c, d, s, w) for d, (s, c, w) in cut.items()])
        if int(table['currentPage']) >= int(table['totalPage']) or (have and len(seen) >= 2):
            break
        start += size
    if not seen:
        raise ValueError('no monthly generation file found')
    say('monthly files read:', len(seen), min(seen), 'to', max(seen))
    if gap:
        say('demand in both sources: days', len(gap), 'mean gap %.2f%%' % (100 * sum(g for g, _ in gap) / len(gap)),
            'largest %.2f%% on %s' % (100 * max(gap)[0], max(gap)[1]))
    if most_cut[0]:
        c, d, s, w = most_cut
        say('most curtailed day %s: %.0f MWh; supply/demand %.4f without it, %.4f with it' % (d, c, s / w, (s + c) / w))
    load = {**{d: v for d, v in early.items() if d < '2024-04-01'}, **load}
    return build('day', gen, load, 'electricity demand of all ten grid areas', {
        'name': 'OCCTO (Organization for Cross-regional Coordination of Transmission Operators, Japan)',
        'url': 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/LOGIN_login',
        'licence': 'free use with source named, edits declared; resale not mentioned',
        'terms': 'https://www.occto.or.jp/assets/keitoujouhou/files/0.keitou_webkohyo_menseki.pdf',
        'caveat': 'Generation comes five to eight weeks after the end of each month and is preliminary.'}, None if full else old)


# ---------- South Korea: one file, 1 Dec 2024 to 5 Aug 2026 ----------

KR_URL = 'https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=FILE_000000007779452&fileDetailSn=1'
KR_HEAD = '날짜,수력,유류,유연탄,원자력,양수,가스,국내탄,태양광(시장),풍력,신에너지 및 기타,태양광(PPA),태양광(BTM),시장수요(PPA 및 BTM 제외)'
KR_FUEL = 'hydro oil coal nuclear pumped_storage gas coal solar wind other solar solar'.split()


def kr(old, full):
    if old and not full:
        say('one-off file, nothing new to read')
        return old
    r = fetch(KR_URL, stream=True)
    size = int(r.headers.get('Content-Length') or 0)
    if not 0 < size <= 150_000_000:
        raise ValueError('file size %d, not read' % size)
    lines = io.TextIOWrapper(r, 'utf-8-sig', newline='')
    if lines.readline().strip() != KR_HEAD:
        raise ValueError('columns have changed')
    day, bad = {}, 0
    for row in csv.reader(lines):
        v = [number(x) for x in row[1:]]
        if len(v) != 13 or None in v:
            bad += 1
            continue
        d = day.setdefault(row[0][:10], [0, [0.0] * 13, 0.0])
        d[0] += 1
        d[1] = [a + b for a, b in zip(d[1], v)]
        d[2] += max(0, v[4])
    say('file', size, 'bytes,', len(day), 'days,', bad, 'unreadable minutes')
    gen, load = {}, {}
    for d, (n, s, pumped) in sorted(day.items()):
        if n < 1426 or n > 1440:                                   # at least 99% of the minutes
            say('LEFT OUT', d, 'has', n, 'minutes')
            continue
        s = [x / n for x in s]
        if adds_up(s[:10], s[12], d):                              # plants in the market = market demand
            g = {}
            for f, x in zip(KR_FUEL, s):
                g[f] = g.get(f, 0) + x
            g['pumped_storage'] = pumped / n
            gen[d], load[d] = g, s[12] + s[10] + s[11]
    return build('day', gen, load, 'market demand plus solar sold outside the market and used behind the meter', {
        'name': 'Korea Power Exchange (KPX) on data.go.kr',
        'url': 'https://www.data.go.kr/data/15179196/fileData.do',
        'licence': 'no restrictions on use (이용허락범위 제한 없음)', 'terms': 'https://www.data.go.kr/ugs/selectPortalPolicyView.do',
        'caveat': 'A one-off file that ends on 5 August 2026.'})


# ---------- Hong Kong ----------

def hk(old, full):
    d = json.loads(fetch('https://www.censtatd.gov.hk/api/get.php?id=915-91201&lang=en&full_series=1'))
    if 'consumption of electricity' not in d['header']['title']:
        raise ValueError('table has changed: ' + d['header']['title'])
    whole, parts = {}, {}
    for x in d['dataSet']:
        if x['freq'] == 'M' and x['sv'] == 'ELEC_LOCAL':
            if x['svDesc'] != 'Terajoule':
                raise ValueError('unit is ' + x['svDesc'])
            p, v = x['period'][:4] + '-' + x['period'][4:], number(x['figure'])
            if v:
                if x['USER_TYPEDesc'] == 'Total':
                    whole[p] = v
                else:
                    parts.setdefault(p, []).append(v)
    load = {p: v / 0.0036 for p, v in whole.items() if adds_up(parts.get(p, []), v, p)}
    return build('month', {}, load, 'electricity used by customers; losses, power stations and exports not included', {
        'name': 'Census and Statistics Department, Hong Kong',
        'url': 'https://www.censtatd.gov.hk/en/web_table.html?id=915-91201',
        'licence': 'commercial use allowed with source named', 'terms': 'https://data.gov.hk/en/terms-and-conditions',
        'caveat': 'Some of March 2023 was billed in April 2023. No generation by month is published.'})


# ---------- China: National Bureau of Statistics, monthly release ----------

CN_LIST = 'https://www.stats.gov.cn/sj/zxfb/'
CN_ROWS = {'发电量（亿千瓦时）': 'all', '规模以上工业发电量（亿千瓦时）': 'all',
           '火力发电量（亿千瓦时）': 'thermal', '水力发电量（亿千瓦时）': 'hydro',
           '核能发电量（亿千瓦时）': 'nuclear', '风力发电量（亿千瓦时）': 'wind', '太阳能发电量（亿千瓦时）': 'solar'}


def cn(old, full):
    links, pages, n = {}, 1, 0
    while n < pages:
        t = fetch(CN_LIST + ('index_%d.html' % n if n else '')).decode('utf-8')
        if n == 0:
            all_pages = int(re.search(r'createPageHTML\((\d+)', t)[1])
            pages = min(all_pages, 100) if full or not old else min(all_pages, 6)
        for h, title in re.findall(r'''href="\./([^"]*t20\d{6}_\d+\.html)"[^>]*title='([^']*)\'''', t):
            m = re.match(r'(\d{4})年(.*)规模以上工业增加值', title)
            if m:
                links[h] = m[1]
        n += 1
    if not links:
        raise ValueError('no monthly release in the list')
    gen, got = {}, 0
    for h, year in sorted(links.items(), reverse=True)[:None if full or not old else 3]:
        rows = list(table_rows(fetch(CN_LIST + h).decode('utf-8')))
        rows = [r[:-1] if len(r) in (4, 6) and r[-1] == '' else r for r in rows]    # some issues have an empty last column
        head = next((r for r in rows if len(r) == 3 and re.fullmatch(r'\d+月|1—2月', r[1] or '') or
                     len(r) == 2 and r[1] == '1—2月'), None)
        if not head:
            raise ValueError('%s: no month in the table head' % h)
        if '—' in head[1]:
            say(year, 'January and February are published together only: both left empty')
            continue
        p, v = '%s-%02d' % (year, int(head[1][:-1])), {}
        for r in rows:
            if r and r[0] in CN_ROWS and len(r) == 5:
                v.setdefault(CN_ROWS[r[0]], number(r[1]))
        if set(v) != set(CN_ROWS.values()) or None in v.values():
            raise ValueError('%s: rows have changed: %s' % (h, v))
        whole = v.pop('all')
        got += 1
        if adds_up(v.values(), whole, p):
            gen[p] = {f: x * 1e5 for f, x in v.items()}            # 100 million kWh = 100,000 MWh
    say('monthly tables read:', got)
    return build('month', gen, {}, None, {
        'name': 'National Bureau of Statistics of China', 'url': 'https://www.stats.gov.cn/english/PressRelease/',
        'licence': 'download and use allowed with source named; resale not settled',
        'terms': 'https://www.stats.gov.cn/english/nbs/200701/t20070104_59236.html',
        'caveat': 'Larger power producers only, as first published; January and February come as one figure and are left empty.'},
        None if full else old)


# ---------- Macau ----------

def mo(old, full):
    ids = {55183: 'total', 55160: 'import', 3004: 'load'}
    body = json.dumps({'indicator_ids': [str(i) for i in ids], 'language': 'en-US', 'types': ['VAL'] * 3,
                       'dataPeriods': ['Monthly'], 'num': 600 if full or not old else 24}).encode()
    d = json.loads(fetch('https://www.dsec.gov.mo/TimeSeriesApi/App/IndicatorValue/LatestSameEndPeriodv3', body,
                         {'Content-Type': 'application/json'}))
    months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()
    v = {k: {} for k in ids.values()}
    for i in d['Value']:
        for x in i['dsecIndicatorData']:
            if x['UnitLabel'] != 'million kWh':
                raise ValueError('unit is ' + x['UnitLabel'])
            m, y = x['ReferencePeriod'].split('/')
            if x['IndicatorValue'] is not None:
                v[ids[i['indicatorId']]]['%s-%02d' % (y, months.index(m[:3]) + 1)] = x['IndicatorValue'] * 1000
    gen, load = {}, {}
    for p, made in v['total'].items():
        gen[p] = {'total': made}
        if p in v['import']:
            # until 2011 the office's own consumption figure is what was billed; since 2012 it equals this sum
            if p < '2012-01' or adds_up([made, v['import'][p]], v['load'].get(p), p):
                load[p] = made + v['import'][p]
    return build('month', gen, load, 'local generation plus imports, losses included', {
        'name': 'Statistics and Census Service (DSEC), Macao', 'url': 'https://www.dsec.gov.mo/ts/',
        'licence': 'no terms found on the pages read', 'terms': None,
        'caveat': 'Most of the electricity is imported from mainland China.'}, None if full else old)


# ---------- Oman: monthly bulletin of the national statistics centre ----------

def om(old, full):
    import openpyxl
    home = fetch('https://www.ncsi.gov.om/').decode('utf-8')
    data = json.loads(re.search(r'(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', home)[1])
    names = [m.lower() for m in 'January February March April May June July August September October November December'.split()]
    found = {}

    def walk(n):
        if isinstance(n, dict):
            m = re.match(r'Monthly Statistical Bulletin\s*:\s*([A-Za-z]+)\s*(\d{4})', str(n.get('title_en')))
            if m and m[1].lower() in names and (n.get('xls_file') or n.get('pdf_file')):
                found['%s-%02d' % (m[2], names.index(m[1].lower()) + 1)] = n.get('xls_file') or n['pdf_file']
            n = list(n.values())
        if isinstance(n, list):
            for x in n:
                walk(x)
    walk(data)
    if not found:
        raise ValueError('no bulletin on the front page')
    short = [m[:3].title() for m in names]

    def sheet(b):
        """{month name: (total, sum of the regions)} and the year to date, from the Excel bulletin."""
        book = openpyxl.load_workbook(io.BytesIO(b), data_only=True, read_only=True)
        rows = next((x for x in (list(w.iter_rows(values_only=True)) for w in book)
                     if any(re.fullmatch(r'\s*\d+\s*-\s*Electricity\s*', str(r[0])) for r in x if r)), [])
        at = next(({str(c).strip(): i for i, c in enumerate(r) if str(c).strip() in short} for r in rows
                   if sum(str(c).strip() in short for c in r) == 3), None)
        ends = next((i for r in rows for i, c in enumerate(r) if re.match(r'\s*Total \(End', str(c))), None)
        a = next((i for i, r in enumerate(rows) if str(r[0]).strip() == 'Gross Production'), None)
        b = next((i for i, r in enumerate(rows) if a and i > a and str(r[0]).strip() == 'Total'), None)
        if not at or ends is None or not b or b - a != 9 or \
                not any(re.search(r'GW\s*\\\s*H', str(c)) for r in rows[:a] for c in r):
            raise ValueError('layout has changed')
        return {m: (rows[b][i], sum(r[i] or 0 for r in rows[a + 1:b])) for m, i in at.items()}, rows[b][ends]

    def pdf(b):
        """The same from the PDF, for the issues of 2025 that have no Excel file."""
        import pypdf
        t = next((x for x in (p.extract_text() for p in pypdf.PdfReader(io.BytesIO(b)).pages) if 'Gross Production' in x), '')
        head = re.search(r'\(\d\d/\d\d\) ([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ([A-Z][a-z]{2})\s+GW \\H\s+Gross Production', t)
        if not head:
            raise ValueError('layout has changed')
        lines = t[head.end():t.index('Net Production')].split('\n')
        rows = [[float(x.replace(',', '')) for x in re.findall(r'(?<![\d.])-?\d[\d,]*\.\d(?!\d)', l)] for l in lines]
        rows = [(l, r) for l, r in zip(lines, rows) if r]
        if len(rows) != 9 or not rows[8][0].startswith('Total') or len(rows[8][1]) != 7 or any(len(r) < 6 for _, r in rows):
            raise ValueError('layout has changed')
        # from the right: last year, month before last, last month, this month
        return {m: (rows[8][1][3 + k], sum(r[k - 4] for _, r in rows[:8])) for k, m in enumerate(head.groups())}, rows[8][1][1]

    gen, year_to_date, oldest = {}, {}, None
    for issue, name in sorted(found.items(), reverse=True)[:None if full or not old else 2]:
        is_pdf = name.endswith('.pdf')
        try:
            b = fetch('https://api.ncsi.gov.om/uploads/%s/%s' % ('pdfs' if is_pdf else 'xls', urllib.parse.quote(name)))
            figures, so_far = (pdf if is_pdf else sheet)(b)
        except urllib.error.HTTPError as e:
            say(issue, 'bulletin not there:', e)
            continue
        except ValueError as e:
            raise ValueError('%s: %s' % (issue, e))
        months = []
        for m, (whole, parts) in figures.items():                  # newest bulletin first, so its revisions win
            mon = short.index(m) + 1
            p = '%d-%02d' % (int(issue[:4]) - (mon > int(issue[5:])), mon)
            months.append(p)
            if p not in gen and adds_up([parts], whole, 'issue %s, %s' % (issue, p)):
                gen[p] = {'total': whole * 1000}
        year_to_date.setdefault(max(months), so_far)
        oldest = min(months), so_far - sum(whole for whole, _ in figures.values())
    if full and oldest and oldest[0][5:] == '02':                  # January = year to April less February to April
        gen[before(oldest[0])] = {'total': oldest[1] * 1000}
    for p, v in sorted(year_to_date.items()):
        months = [q for q in gen if q[:4] == p[:4] and q <= p]
        if len(months) == int(p[5:]):
            say('published total to %s: %.1f GWh, sum of months %.1f' % (p, v, sum(gen[q]['total'] for q in months) / 1000))
    return build('month', gen, {}, None, {
        'name': 'National Centre for Statistics and Information (NCSI), Oman', 'url': 'https://www.ncsi.gov.om/publications',
        'licence': 'Open Government Licence - Sultanate of Oman (commercial use allowed, compatible with CC BY 4.0)',
        'terms': 'https://www.ncsi.gov.om/assets/docs/gov_license.pdf',
        'caveat': "Preliminary. Industry's own power plants are not included."}, None if full else old)


# ---------- Armenia: monthly report of the statistical committee ----------

# Section 1.2.1 has the year to date by kind of plant, in Russian and in Armenian. All thermal plants there burn natural gas.
AM_ROWS = {'r': {'total': 'Электроэнергия', 'gas': 'ТЭЦ', 'hydro': 'ГЭС', 'nuclear': 'ААЭС', 'wind': '[Вв]етряные электростанции|ВЭС|Другие источники', 'solar': '[Сс]олнечные электростанции'},
           'a': {'total': 'Էլեկտրաէներգիա', 'gas': 'ՋԷԿ', 'hydro': 'ՀԷԿ', 'nuclear': 'ՀԱԷԿ', 'wind': 'հողմային էլեկտրակայաններ', 'solar': 'արևային էլեկտրակայաններ'}}
_am = {}


def am_to_date(p):
    """{fuel: GWh from January to the month}, or None. The fuels must add up to the printed total."""
    import pypdf
    if p in _am:
        return _am[p]
    _am[p] = None
    for lang, names in AM_ROWS.items():                            # now and then one of the two editions has a misprint
        try:
            b = fetch('https://armstat.am/file/article/sv_%s_%s%s_121.pdf' % (p[5:], p[2:4], lang))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            continue
        if b[:4] != b'%PDF':
            continue
        t = re.sub(r'\s+', ' ', ' '.join(x.extract_text() or '' for x in pypdf.PdfReader(io.BytesIO(b)).pages[-3:]))
        head = re.search(names['total'] + r'[^\d,]?1?, [^\d]{5,40}\d', t)
        if not head:
            continue
        v = {}
        for f, name in names.items():
            m = re.search('(?:%s)1?[^\\d]{0,40}?(\\d,\\d{3}\\.\\d|\\d[\\d ]*[.,]\\d)(?=1?[^\\d.,])' % name, t[head.start():head.start() + 700])
            if m:
                v[f] = float(re.match(r'\d,\d{3}\.\d|\d{4,}[.,]\d|\d{1,3}(?: \d{3})*[.,]\d', m[1])[0].replace(' ', '').replace(',', '' if ',' in m[1] and '.' in m[1] else '.'))
        whole = v.pop('total', 0)
        if p == '2018-02':                                         # this report has the two names the wrong way round, as the one of February 2019 shows
            v['hydro'], v['nuclear'] = v['nuclear'], v['hydro']
        if len(v) >= 4 and abs(sum(v.values()) - whole) <= 0.5:
            _am[p] = v
            break
        say(p, lang, 'plants add up to %.1f, printed total %.1f' % (sum(v.values()), whole))
    return _am[p]


def am_split(p, total):
    """The month by fuel in MWh: the year to date less that of the month before. None if it does not fit the month's own total (GWh)."""
    now = am_to_date(p)
    then = {} if p[5:] == '01' else am_to_date(before(p))
    if now is None or then is None:
        return None
    v = {f: round(x - then.get(f, 0), 1) for f, x in now.items()}
    if any(x < -0.2 for x in v.values()) or abs(sum(v.values()) - total) > max(1, 0.005 * total):
        say('fuels left out', p, v, 'total', total)
        return None
    return {f: max(0, x) * 1000 for f, x in v.items()}


def am(old, full):
    import pypdf
    today = date.today()
    first = '2012-01'
    p = '%d-%02d' % (today.year, today.month)
    if old and not full:
        first = p
        for _ in range(4):
            first = before(first)
    month, to_date, missing = {}, {}, []
    while p > first or p == first:
        p = before(p)
        if p < first:
            break
        url = 'https://armstat.am/file/article/sv_%s_%sr_03.pdf' % (p[5:], p[2:4])
        try:
            b = fetch(url)
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            missing.append(p)
            continue
        if b[:4] != b'%PDF':
            missing.append(p)
            continue
        t = re.sub(r'\s+', ' ', ' '.join(x.extract_text() for x in pypdf.PdfReader(io.BytesIO(b)).pages))
        m = re.search(r'Производство электроэнергии\s?\d? ?\s*млн\. ?квт\. ?час\s+((?:[\d.,x]+ ?)+)', t, re.I)
        if not m or not re.search(r'%s' % p[:4], t):
            say('LEFT OUT', p, 'line not found')
            continue
        # month, % on a year before, % on last month, year to date, %; an "x" stands where no % is given
        n = [None if x[0] == 'x' else float(x.replace(' ', '').replace(',', '.'))
             for x in re.findall(r'x\d?(?=\s|$)|\d{1,3}(?: \d{3})+[.,]\d|\d+[.,]\d', m[1])]
        if p[5:] == '01':
            if len(n) < 2 or not n[0]:
                say('LEFT OUT', p, n)
                continue
            month[p] = to_date[p] = n[0]
        elif len(n) == 5 and n[0] and n[3]:
            month[p], to_date[p] = n[0], n[3]
        else:
            say('LEFT OUT', p, 'unexpected figures', n)
    if missing:
        say('no report under the usual name:', missing)
    gen = {}
    for p, v in sorted(month.items()):
        # the month must fit the printed year to date, this report's or, if that is misprinted, the next one's
        fits = p[5:] == '01'
        for back in (1, 2):
            for ahead in (0, 1):
                a, e = before(p), following(p) if ahead else p
                n = v + (month.get(e, 1e9) if ahead else 0)
                if back == 2:
                    n, a = n + month.get(a, 1e9), before(a)
                base = 0 if a[:4] != p[:4] else to_date.get(a)
                if e[:4] == p[:4] and base is not None and e in to_date and abs(base + n - to_date[e]) <= 0.002 * to_date[e]:
                    fits = True
        if old and not full and p == min(month):                   # the report before it was not read this time
            continue
        if fits:
            gen[p] = am_split(p, v) or {'total': v * 1000}
        else:
            say('LEFT OUT', p, v, 'does not fit the year to date', to_date.get(before(p)), '->', to_date[p])
    for p in sorted(to_date):
        if p[5:] == '12' and all(p[:5] + '%02d' % m in gen for m in range(1, 13)):
            say(p[:4], 'sum of months %.1f, published %.1f GWh' % (sum(sum(gen[p[:5] + '%02d' % m].values()) for m in range(1, 13)) / 1000, to_date[p]))
    return build('month', gen, {}, None, {
        'name': 'Statistical Committee of the Republic of Armenia (Armstat)', 'url': 'https://armstat.am/en/?nid=82',
        'licence': 'all rights reserved, source to be named; resale not mentioned', 'terms': 'https://armstat.am/en/?nid=82',
        'caveat': 'Preliminary. Thermal plants, which burn natural gas, are shown as gas. From September 2023 power that own-use producers exchange with the grid is counted too.'}, None if full else old)


READERS = {'JP': jp, 'KR': kr, 'HK': hk, 'CN': cn, 'MO': mo, 'OM': om, 'AM': am}


def main():
    global requests
    full, wanted = '--full' in sys.argv, [a for a in sys.argv[1:] if a in READERS] or list(READERS)
    os.makedirs(OUT, exist_ok=True)
    failed = 0
    for c in wanted:
        path, requests, t0 = os.path.join(OUT, c + '.json'), 0, time.time()
        print(c, flush=True)
        try:
            old = json.load(open(path, encoding='utf-8')) if os.path.exists(path) else None
            r = READERS[c](old, full)
            n = {len(v) for v in list(r['series'].values()) + ([r['load']] if r['load'] else [])}
            if len(n) != 1:
                raise ValueError('lists of different length')
            with open(path + '.new', 'w', encoding='utf-8') as f:
                json.dump(r, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(path + '.new', path)
            for name, v in list(r['series'].items()) + ([('LOAD', r['load'])] if r['load'] else []):
                idx = [i for i, x in enumerate(v) if x is not None]
                p = [r['first']]
                while len(p) < len(v):
                    p.append(following(p[-1]))
                say('%-15s %s to %s, %d empty between, newest %s %s' % (
                    name, p[idx[0]], p[idx[-1]], idx[-1] - idx[0] + 1 - len(idx), v[idx[-1]], r['unit']))
        except Exception as e:
            failed += 1
            say('FAILED', type(e).__name__, e)
        say('%d requests, %.0f s' % (requests, time.time() - t0))
    sys.exit(1 if failed == len(wanted) else 0)


if __name__ == '__main__':
    main()
