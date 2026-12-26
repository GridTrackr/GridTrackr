"""Builds public/data/world-geo.json: pre-projected SVG paths for every country,
so the browser needs no map library.

Input: world-atlas countries-50m.json (Natural Earth, public domain), e.g. from
https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json

    python -I scripts/build-world-geo.py path/to/countries-50m.json public/data/world-geo.json

Projection: Equal Earth (Savric, Patterson & Jenny 2018), Antarctica left out.
"""
import json
import math
import sys

W, H = 1600, 760
A1, A2, A3, A4 = 1.340264, -0.081106, 0.000893, 0.003796
M = math.sqrt(3) / 2

# ISO 3166 numeric -> alpha-2 for the countries the site links data to (others keep their numeric id).
NUM2 = {
    '008': 'AL', '040': 'AT', '056': 'BE', '070': 'BA', '100': 'BG', '191': 'HR', '196': 'CY', '203': 'CZ',
    '208': 'DK', '233': 'EE', '246': 'FI', '250': 'FR', '276': 'DE', '300': 'GR', '348': 'HU', '352': 'IS',
    '372': 'IE', '380': 'IT', '428': 'LV', '440': 'LT', '442': 'LU', '470': 'MT', '498': 'MD', '499': 'ME',
    '528': 'NL', '807': 'MK', '578': 'NO', '616': 'PL', '620': 'PT', '642': 'RO', '688': 'RS', '703': 'SK',
    '705': 'SI', '724': 'ES', '752': 'SE', '756': 'CH', '804': 'UA', '826': 'GB', '792': 'TR', '268': 'GE',
    '840': 'US', '124': 'CA', '484': 'MX', '076': 'BR',
    '392': 'JP', '410': 'KR', '156': 'CN', '356': 'IN', '158': 'TW', '702': 'SG', '458': 'MY', '764': 'TH',
    '360': 'ID', '586': 'PK', '050': 'BD', '704': 'VN', '608': 'PH', '036': 'AU', '634': 'QA', '784': 'AE',
    '643': 'RU', '554': 'NZ', '818': 'EG', '012': 'DZ', '566': 'NG', '682': 'SA', '364': 'IR', '512': 'OM',
}

# Parts of a country the grid data does not cover get their own shape, so the map does not light them up.
# id: (lon min, lat min, lon max, lat max) of the covered part, name of the rest
SPLIT = {'US': ((-126, 24, -66, 50), 'Alaska and Hawaii (US)'), 'FR': ((-6, 41, 10, 52), 'Overseas France')}


def project(lon, lat):
    lam, phi = math.radians(lon), math.radians(lat)
    t = math.asin(M * math.sin(phi))
    t2 = t * t
    t6 = t2 * t2 * t2
    x = lam * math.cos(t) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)))
    y = t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2))
    # x range about +-2.7066, y about +-1.3173
    sx = W / (2 * 2.7066 + 0.02)
    return W / 2 + x * sx, H / 2 - y * sx - 8


def main(src, dst):
    topo = json.load(open(src, encoding='utf-8'))
    sc, tr = topo['transform']['scale'], topo['transform']['translate']
    arcs = []
    for arc in topo['arcs']:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sc[0] + tr[0], y * sc[1] + tr[1]))
        arcs.append(pts)

    def ring(idx):
        out = []
        for i in idx:
            pts = arcs[i] if i >= 0 else arcs[~i][::-1]
            out.extend(pts if not out else pts[1:])
        return out

    def clip(r, lo, hi):
        # Sutherland-Hodgman against lo <= lon <= hi
        def cut(pts, inside, xedge):
            res = []
            for i, cur in enumerate(pts):
                prev = pts[i - 1]
                if inside(cur):
                    if not inside(prev):
                        t = (xedge - prev[0]) / (cur[0] - prev[0])
                        res.append((xedge, prev[1] + t * (cur[1] - prev[1])))
                    res.append(cur)
                elif inside(prev):
                    t = (xedge - prev[0]) / (cur[0] - prev[0])
                    res.append((xedge, prev[1] + t * (cur[1] - prev[1])))
            return res
        r = cut(r, lambda q: q[0] >= lo, lo)
        return cut(r, lambda q: q[0] <= hi, hi) if r else r

    def split_antimeridian(r):
        # unwrap longitudes so the ring is continuous, then cut it at +-180
        u, off = [r[0]], 0.0
        for (l0, _), (l1, b1) in zip(r, r[1:]):
            if l1 - l0 > 180: off -= 360
            elif l0 - l1 > 180: off += 360
            u.append((l1 + off, b1))
        lons = [q[0] for q in u]
        if min(lons) >= -180 - 1e-9 and max(lons) <= 180 + 1e-9:
            return [r]
        out = []
        for k in (-1, 0, 1):
            part = clip(u, -180 + 360 * k, 180 + 360 * k)
            if len(part) >= 3:
                out.append([(lon - 360 * k, lat) for lon, lat in part])
        return out

    def ring_path(r):
        d, last = [], None
        for lon, lat in r:
            p = project(lon, lat)
            if last and abs(p[0] - last[0]) < 0.18 and abs(p[1] - last[1]) < 0.18:
                continue
            d.append(p)
            last = p
        if len(d) < 3:
            d = [project(lon, lat) for lon, lat in r]  # tiny island or country: keep full detail
        if len(d) < 3:
            return '', 0, None
        area = 0.0
        for (x1, y1), (x2, y2) in zip(d, d[1:] + d[:1]):
            area += x1 * y2 - x2 * y1
        # relative steps in 1/100 px keep the file small
        q = [(round(x * 100), round(y * 100)) for x, y in d]
        num = lambda v: f'{v / 100:.2f}'.rstrip('0').rstrip('.').replace('0.', '.', 1) if abs(v) < 100 else f'{v / 100:.2f}'.rstrip('0').rstrip('.')
        steps = [num(x2 - x1) + (',' if y2 >= y1 else '') + num(y2 - y1) for (x1, y1), (x2, y2) in zip(q, q[1:]) if (x1, y1) != (x2, y2)]
        s = f'M{q[0][0] / 100},{q[0][1] / 100}l' + ' '.join(steps) + 'z'
        return s, abs(area) / 2, d

    out = []
    for g in topo['objects']['countries']['geometries']:
        num = g.get('id')
        name = g.get('properties', {}).get('name', '')
        if name == 'Antarctica' or g.get('type') not in ('Polygon', 'MultiPolygon'):
            continue
        polys = g['arcs'] if g['type'] == 'MultiPolygon' else [g['arcs']]
        parts, best, rest = [], (0, None), []
        cid = NUM2.get(num, f'n{num}' if num else name)
        for poly in polys:
            if cid in SPLIT:
                (x0, y0, x1, y1), _ = SPLIT[cid]
                lon, lat = ring(poly[0])[0]
                if not (x0 <= lon <= x1 and y0 <= lat <= y1):
                    rest += [res[0] for q in poly for piece in split_antimeridian(ring(q)) if (res := ring_path(piece))[0]]
                    continue
            for k, r in enumerate(poly):
                for piece in split_antimeridian(ring(r)):
                    res = ring_path(piece)
                    if not res[0]:
                        continue
                    s, a, pts = res
                    parts.append(s)
                    if k == 0 and (best[1] is None or a > best[0]):
                        best = (a, pts)
        if not parts:
            continue
        pts = best[1]
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        if rest:
            out.append({'id': f'{cid}-rest', 'name': SPLIT[cid][1], 'd': ''.join(rest), 'c': [0, 0]})
        prev = next((o for o in out if o['id'] == cid), None)
        if prev:  # same ISO code twice (e.g. small territories): merge into one shape
            prev['d'] += ''.join(parts)
            if best[0] > prev.get('_a', 0):
                prev['c'], prev['_a'] = [round(cx), round(cy)], best[0]
            continue
        out.append({'id': cid, 'name': name, 'd': ''.join(parts), 'c': [round(cx), round(cy)], '_a': best[0]})
    for o in out:
        o.pop('_a', None)

    json.dump({'width': W, 'height': H, 'countries': out}, open(dst, 'w', encoding='utf-8'), separators=(',', ':'))
    print('wrote', len(out), 'countries')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
