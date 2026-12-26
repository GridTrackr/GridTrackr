"""Replaces the United States in public/data/areas.json with EIA's 13 regions, made of whole counties.

Input, both US government data in the public domain:
  control.json   HIFLD "Control Areas" as GeoJSON features with a NAME (the areas of the balancing authorities, made from FERC 714, EIA 860/861 and Census TIGER)
  counties.json  Census county outlines as TopoJSON: https://cdn.jsdelivr.net/npm/us-atlas@3/counties-10m.json

    python -I scripts/build-us-regions.py control.json counties.json public/data/areas.json

A county goes to the region whose operators cover most of it; where they overlap, to the operator with the smallest area.
Patches of a few counties inside another region are given to their neighbour, so the borders are approximate.
"""
import collections
import json
import sys

# Which operators make up a region: EIA-930 reference tables. Words from the names in control.json.
REGIONS = {
    'CAL': ['CALIFORNIA INDEPENDENT', 'NORTHERN CALIFORNIA', 'IMPERIAL IRR', 'LOS ANGELES', 'TURLOCK'],
    'CAR': ['DUKE ENERGY PROGRESS', 'DUKE ENERGY CAROLINAS', 'SOUTH CAROLINA', 'YADKIN'],
    'CENT': ['SOUTHWEST POWER POOL', 'SOUTHWESTERN POWER ADMIN'],
    'FLA': ['FLORIDA', 'SEMINOLE', 'JEA', 'HOMESTEAD', 'TAMPA', 'NEW SMYRNA', 'GAINESVILLE', 'TALLAHASSEE'],
    'MIDA': ['PJM', 'OHIO VALLEY'],
    'MIDW': ['MIDCONTINENT', 'ASSOCIATED ELECTRIC', 'LOUISVILLE', 'ELECTRIC ENERGY, INC'],
    'NE': ['ISO NEW ENGLAND'], 'NY': ['NEW YORK INDEPENDENT'],
    'NW': ['ROCKY MOUNTAIN REGION', 'BONNEVILLE', 'PACIFICORP', 'NORTHWESTERN ENERGY', 'NEVADA POWER', 'IDAHO', 'UGP WEST', 'AVISTA', 'COLORADO', 'PUGET',
           'TACOMA', 'DOUGLAS', 'PORTLAND', 'NATURENER', 'CHELAN', 'GRANT COUNTY', 'SEATTLE'],
    'SE': ['SOUTHERN COMPANY', 'POWERSOUTH', 'SOUTHEASTERN POWER'],
    'SW': ['DESERT SOUTHWEST', 'NEW MEXICO', 'EL PASO', 'ARIZONA PUBLIC', 'SALT RIVER', 'TUCSON'],
    'TEN': ['TENNESSEE VALLEY'], 'TEX': ['RELIABILITY COUNCIL OF TEXAS'],
}
AWAY = {'02', '15', '60', '66', '69', '72', '78'}  # Alaska, Hawaii and the territories are not in EIA-930
SMALL = 16  # patches of fewer counties than this join their neighbour


def inside(x, y, ring):
    hit, j = False, len(ring) - 1
    for i in range(len(ring)):
        (x1, y1), (x2, y2) = ring[i], ring[j]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
        j = i
    return hit


def size(ring):  # signed area
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])) / 2


def simplify(p, tol):
    keep, stack = {0, len(p) - 1}, [(0, len(p) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = p[a], p[b]
        dx, dy = x2 - x1, y2 - y1
        n, far, at = dx * dx + dy * dy, 0, None
        for i in range(a + 1, b):
            t = max(0, min(1, ((p[i][0] - x1) * dx + (p[i][1] - y1) * dy) / n)) if n else 0
            d = (p[i][0] - x1 - t * dx) ** 2 + (p[i][1] - y1 - t * dy) ** 2
            if d > far:
                far, at = d, i
        if far > tol * tol:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [p[i] for i in sorted(keep)]


def main(control, counties, dst):
    areas, left = [], []
    for f in json.load(open(control, encoding='utf-8')):
        name, region = f['properties']['NAME'], next((r for r, words in REGIONS.items() if any(w in f['properties']['NAME'] for w in words)), None)
        if not region:
            left.append(name)
            continue
        g = f['geometry']
        polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
        total = sum(abs(size(p[0])) for p in polys)
        for p in polys:
            xs, ys = [q[0] for q in p[0]], [q[1] for q in p[0]]
            areas.append((min(xs), min(ys), max(xs), max(ys), p, region, total))
    print('not used:', left)

    topo = json.load(open(counties, encoding='utf-8'))
    (sx, sy), (tx, ty) = topo['transform']['scale'], topo['transform']['translate']
    arcs = []
    for a in topo['arcs']:
        x = y = 0
        pts = []
        for dx, dy in a:
            x, y = x + dx, y + dy
            pts.append((x * sx + tx, y * sy + ty))
        arcs.append(pts)
    line = lambda i: arcs[i] if i >= 0 else arcs[~i][::-1]
    shape = {}
    for c in topo['objects']['counties']['geometries']:
        if c['id'][:2] not in AWAY:
            shape[c['id']] = c['arcs'] if c['type'] == 'MultiPolygon' else [c['arcs']]

    # the region of each county, from a grid of points inside it
    region = {}
    for cid, polys in shape.items():
        rings = [[q for i in p[0] for q in line(i)[:-1]] for p in polys]
        big = max(rings, key=lambda r: abs(size(r + r[:1])))
        x0, x1, y0, y1 = min(q[0] for q in big), max(q[0] for q in big), min(q[1] for q in big), max(q[1] for q in big)
        votes, here = collections.Counter(), [a for a in areas if a[0] <= x1 and a[2] >= x0 and a[1] <= y1 and a[3] >= y0]
        for i in range(1, 4):
            for j in range(1, 4):
                x, y = x0 + (x1 - x0) * i / 4, y0 + (y1 - y0) * j / 4
                if not inside(x, y, big):
                    continue
                on = [(t, r) for a, b, c, d, p, r, t in here if a <= x <= c and b <= y <= d and inside(x, y, p[0]) and not any(inside(x, y, h) for h in p[1:])]
                if on:
                    votes[min(on)[1]] += 1
        region[cid] = votes.most_common(1)[0][0] if votes else None

    # Where control.json is out of date or too fine: the Dakotas and Nebraska are in the Southwest Power Pool, the Texan border in ERCOT
    # apart from the area around El Paso, New Mexico and Arizona in the Southwest, and Oklahoma is shown as one with its neighbours.
    for cid, r in region.items():
        state = cid[:2]
        if (r == 'NW' and state in ('46', '38', '31')) or (r == 'MIDW' and state == '40'):
            region[cid] = 'CENT'
        elif r == 'SW' and state == '48' and cid not in ('48141', '48229', '48109'):
            region[cid] = 'TEX'
        elif r == 'NW' and state in ('35', '04'):
            region[cid] = 'SW'

    # neighbours, by the length of the shared border
    owner, near = collections.defaultdict(list), collections.defaultdict(collections.Counter)
    for cid, polys in shape.items():
        for p in polys:
            for r in p:
                for i in r:
                    owner[i if i >= 0 else ~i].append(cid)
    for i, who in owner.items():
        if len(who) == 2:
            d = sum(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** .5 for a, b in zip(arcs[i], arcs[i][1:]))
            near[who[0]][who[1]] += d
            near[who[1]][who[0]] += d
    while None in region.values():
        fill = {}
        for c in [c for c, r in region.items() if r is None]:
            v = collections.Counter()
            for o, d in near[c].items():
                if region[o]:
                    v[region[o]] += d
            if v:
                fill[c] = v.most_common(1)[0][0]
        if not fill:
            break
        region.update(fill)
    for _ in range(30):  # small patches join the neighbour they share most border with
        seen, before = set(), dict(region)
        for c in list(region):
            if c in seen:
                continue
            patch, todo = {c}, [c]
            while todo:
                for o in near[todo.pop()]:
                    if o not in patch and region[o] == region[c]:
                        patch.add(o)
                        todo.append(o)
            seen |= patch
            if len(patch) < min(SMALL, sum(r == region[c] for r in region.values())):
                v = collections.Counter()
                for q in patch:
                    for o, d in near[q].items():
                        if o not in patch and region[o]:
                            v[region[o]] += d
                if v:
                    region.update(dict.fromkeys(patch, v.most_common(1)[0][0]))
        if region == before:
            break
    print(collections.Counter(region.values()))

    thin = {}
    def slim(i):
        k = i if i >= 0 else ~i
        if k not in thin:
            p = arcs[k]
            s = simplify(p, 0.006) if p[0] != p[-1] else simplify(p[:len(p) // 2 + 1], 0.006)[:-1] + simplify(p[len(p) // 2:], 0.006)
            thin[k] = [[round(x, 3), round(y, 3)] for x, y in s]
        return thin[k] if i >= 0 else thin[k][::-1]

    out = []
    for r in sorted(REGIONS):
        used = collections.Counter(i if i >= 0 else ~i for c, polys in shape.items() if region[c] == r for p in polys for ring in p for i in ring)
        border = {i for i, n in used.items() if n % 2}  # a line used from both sides lies inside the region
        at = collections.defaultdict(set)
        for i in border:
            at[arcs[i][0]].add(i)
            at[arcs[i][-1]].add(i)
        rings = []
        while border:  # follow the lines from end to end until they close
            i = border.pop()
            first, ring, end = arcs[i][0], list(slim(i)), arcs[i][-1]
            at[first].discard(i)
            at[end].discard(i)
            while end != first and at[end]:
                i = at[end].pop()
                border.discard(i)
                k = i if arcs[i][0] == end else ~i
                ring += slim(k)[1:]
                end = line(k)[-1]
                at[end].discard(i)
            if len(ring) > 3:
                rings.append(ring if ring[0] == ring[-1] else ring + ring[:1])
        rings.sort(key=lambda q: -abs(size(q)))
        polys = []
        for q in rings:  # largest first: a ring inside an earlier one is a hole in it
            home = next((p for p in polys if sum(inside(*v, p[0]) for v in q[::max(1, len(q) // 7)]) > 3), None)
            if home:
                home.append(q)
            elif abs(size(q)) > 0.0008:
                polys.append([q])
        out.append({'type': 'Feature', 'properties': {'country': 'US', 'zone': f'US-{r}'}, 'geometry': {'type': 'MultiPolygon', 'coordinates': polys}})
        print(r, len(polys), 'parts', sum(len(q) for p in polys for q in p), 'points')
    all_ = json.load(open(dst, encoding='utf-8'))
    all_['features'] = [f for f in all_['features'] if f['properties']['country'] != 'US'] + out
    json.dump(all_, open(dst, 'w', encoding='utf-8'), separators=(',', ':'))


if __name__ == '__main__':
    main(*sys.argv[1:])
