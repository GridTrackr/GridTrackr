"""Builds public/data/dots.json: the land as evenly spaced dots on the flat (web Mercator) map.

Input: world-geo.json, Natural Earth 1:50m country outlines (public domain) in the Equal Earth projection, kept in this repo's history:

    git show b596ebd:public/data/world-geo.json > world-geo.json
    python scripts/build-dots.py world-geo.json public/data/dots.json
"""
import json
import math
import re
import sys

COLS = 600  # dots around the world
A1, A2, A3, A4, M = 1.340264, -0.081106, 0.000893, 0.003796, math.sqrt(3) / 2


def rings(d):
    for part in d.split('M')[1:]:
        v = [float(x) for x in re.findall(r'-?(?:\d+\.?\d*|\.\d+)', part)]
        x, y, out = 0, 0, []
        for dx, dy in zip(v[::2], v[1::2]):
            x += dx
            y += dy
            out.append((x, y))
        yield out + out[:1]


def main(src, dst):
    geo = json.load(open(src, encoding='utf-8'))
    w, h = geo['width'], geo['height']
    scale = w / (2 * 2.7066 + 0.02)
    shapes = [[(a, b) for r in rings(c['d']) for a, b in zip(r, r[1:]) if a[1] != b[1]] for c in geo['countries']]
    rows, total, step = [], 0, 360 / COLS
    for i in range(round(130 / step), round(-68 / step), -1):  # 78 north to 56 south
        t = math.asin(M * math.tanh(math.radians(i * step)))  # sin of the latitude is tanh of the Mercator height
        t2 = t * t
        y = h / 2 - 8 - t * (A1 + A2 * t2 + t2 ** 3 * (A3 + A4 * t2)) * scale
        deg = math.degrees(M * (A1 + 3 * A2 * t2 + t2 ** 3 * (7 * A3 + 9 * A4 * t2)) / math.cos(t)) / scale  # one pixel along this row
        on = set()
        for edges in shapes:
            cross = sorted((a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) - w / 2) * deg for a, b in edges if (a[1] > y) != (b[1] > y))
            for a, b in zip(cross[::2], cross[1::2]):
                on.update(range(max(0, math.ceil((a + 180) / step)), min(COLS - 1, math.floor((b + 180) / step)) + 1))
        runs = []
        for k in sorted(on):
            if runs and runs[-2] + runs[-1] == k:
                runs[-1] += 1
            else:
                runs += [k, 1]
        if runs:
            rows.append([i, *runs])
            total += len(on)
    json.dump({'cols': COLS, 'rows': rows}, open(dst, 'w', encoding='utf-8'), separators=(',', ':'))
    print('dots', total)


if __name__ == '__main__':
    main(*sys.argv[1:])
