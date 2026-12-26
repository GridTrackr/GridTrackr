"""Builds public/data/globe.json: what the front page globe draws. Dots for land, simple outlines for covered countries.

Input: Natural Earth ne_10m_admin_0_map_units.geojson (public domain) and our own areas.json (see build-areas.py).

    python scripts/build-globe.py map_units.geojson public/data/areas.json public/data/globe.json
"""
import importlib.util
import json
import math
import pathlib
import sys

spec = importlib.util.spec_from_file_location('areas', pathlib.Path(__file__).with_name('build-areas.py'))
areas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(areas)

STEP = 1.1  # degrees between dots


def polygons(features):
    for f in features:
        g = f['geometry']
        yield from (g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']])


def land(features):
    """Rows of evenly spaced dots: [latitude, dots around the globe, first, count, first, count, ...]."""
    edges = [(a[0], a[1], b[0], b[1]) for poly in polygons(features) for ring in poly for a, b in zip(ring, ring[1:]) if a[1] != b[1]]
    rows, total = [], 0
    for i in range(round(142 / STEP)):  # 58 south to 84 north; Antarctica is left out
        lat = round(-58 + i * STEP, 3)
        n = round(360 * math.cos(math.radians(lat)) / STEP)
        cross = sorted(x1 + (lat - y1) * (x2 - x1) / (y2 - y1) for x1, y1, x2, y2 in edges if (y1 > lat) != (y2 > lat))
        # A shared border is crossed twice at the same place, so even-odd pairs still give the land.
        on = sorted({k for a, b in zip(cross[::2], cross[1::2]) for k in range(math.ceil((a + 180) * n / 360), math.floor((b + 180) * n / 360) + 1) if k < n})
        runs = []
        for k in on:
            if runs and runs[-2] + runs[-1] == k:
                runs[-1] += 1
            else:
                runs += [k, 1]
        if runs:
            rows.append([lat, n, *runs])
            total += len(on)
    print('dots', total)
    return rows


def size(r):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:]))) / 2


def outline(ring, tol):
    s = areas.simplify(ring, tol)
    out = [s[0]]
    for (x1, y1), (x2, y2) in zip(s, s[1:]):  # long straight borders need points in between to curve with the globe
        k = math.ceil(max(abs(x2 - x1), abs(y2 - y1)) / 2)
        out += [[round(x1 + (x2 - x1) * j / k, 2), round(y1 + (y2 - y1) * j / k, 2)] for j in range(1, k + 1)]
    return out


def main(units, zones, dst):
    shapes = {}
    for f in json.load(open(zones, encoding='utf-8'))['features']:
        c = f['properties']['country']
        for poly in polygons([f]):
            big = c in ('US', 'AU')
            if size(poly[0]) < (0.2 if big else 0.03):
                continue
            ring = outline(poly[0], 0.12 if big else 0.05)
            if len(ring) >= 4:
                shapes.setdefault(c, []).append([v for p in ring for v in p])
    out = {'land': land(json.load(open(units, encoding='utf-8'))['features']), 'countries': shapes}
    json.dump(out, open(dst, 'w', encoding='utf-8'), separators=(',', ':'))
    print({c: (len(r), sum(map(len, r)) // 2) for c, r in shapes.items()})


if __name__ == '__main__':
    main(*sys.argv[1:])
