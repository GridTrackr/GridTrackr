"""Europe's transmission grid, 220 kV and up, from OpenStreetMap: public/data/grid.json.

Read from the ready-made extract "Prebuilt Electricity Network for PyPSA-Eur based on OpenStreetMap Data" (Zenodo, about 21 MB):
download buses.csv, lines.csv and links.csv of the newest version into a folder, then run  python scripts/grid.py <folder> <version> <date>.
OpenStreetMap's licence (ODbL) covers this file and everything made from it. It is kept apart from all other GridTrackr data:
nothing here refers to our power figures, and nothing there refers to this.
"""
import csv
import json
import math
import pathlib
import sys

OUT = pathlib.Path(__file__).resolve().parent.parent / 'public/data/grid.json'
LEFT_OUT = {'UA', 'FI'}  # Ukraine for safety; Finland until its security rules have been checked
TOLERANCE = 40  # metres a simplified line may be off


def rows(path):
    with open(path, encoding='utf-8', newline='') as f:
        return list(csv.DictReader(f, quotechar="'"))


def points(wkt):
    return [tuple(map(float, p.split())) for p in wkt[wkt.index('(') + 1:wkt.rindex(')')].split(',')]


def simple(pts):
    """Douglas-Peucker, on a plane that is true to scale at the line's own latitude."""
    k = math.cos(math.radians(sum(p[1] for p in pts) / len(pts)))
    xy = [(x * 111320 * k, y * 110570) for x, y in pts]
    keep, todo = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while todo:
        a, b = todo.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        n, far, at = dx * dx + dy * dy, 0, None
        for i in range(a + 1, b):
            px, py = xy[i][0] - ax, xy[i][1] - ay
            t = max(0, min(1, (px * dx + py * dy) / n)) if n else 0
            d = math.hypot(px - t * dx, py - t * dy)
            if d > far:
                far, at = d, i
        if far > TOLERANCE:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def packed(pts):
    """The usual encoded polyline: latitude and longitude to five decimals, each as the step from the one before."""
    out, last = [], (0, 0)
    for x, y in pts:
        now = (round(y * 1e5), round(x * 1e5))
        for a, b in zip(now, last):
            v = (a - b) << 1
            v = ~v if a < b else v
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1f)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        last = now
    return ''.join(out)


def main(folder, version, date):
    folder = pathlib.Path(folder)
    buses = {b['bus_id']: b for b in rows(folder / 'buses.csv') if b['under_construction'] == 'f'}
    # A substation has one bus for each voltage; they share the part of the name before the voltage. "virtual" ones are where lines meet or branch.
    stem = lambda i: i.rsplit('-', 1)[0] if i.rsplit('-', 1)[-1].isdigit() else i
    lines, used, dropped = [], set(), 0
    for kind, file in (('ac', 'lines.csv'), ('dc', 'links.csv')):
        for r in rows(folder / file):
            ends = [buses.get(r[k]) for k in ('bus0', 'bus1')]
            if r['under_construction'] != 'f' or None in ends or LEFT_OUT & {e['country'] for e in ends}:
                dropped += 1
                continue
            lines.append((kind, r, ends))
            used |= {stem(r['bus0']), stem(r['bus1'])}
    subs = {}
    for i, b in buses.items():
        if stem(i) in used and not i.startswith('virtual_'):
            s = subs.setdefault(stem(i), {'c': b['country'], 'p': points(b['geometry'])[0], 'v': set()})
            if b['dc'] == 'f':
                s['v'].add(int(float(b['voltage'])))
    ids = list(subs)
    at = {s: n for n, s in enumerate(ids)}
    countries = sorted({e['country'] for _, _, ends in lines for e in ends})
    code = {c: n for n, c in enumerate(countries)}
    out = {
        'name': 'European transmission grid, 220 kV and up',
        'source': {'name': 'OpenStreetMap', 'url': 'https://www.openstreetmap.org/copyright', 'licence': 'ODbL 1.0', 'licence_url': 'https://opendatacommons.org/licenses/odbl/1-0/',
                   'credit': '© OpenStreetMap contributors', 'by_way_of': f'Prebuilt Electricity Network for PyPSA-Eur based on OpenStreetMap Data, version {version}', 'by_way_of_url': 'https://zenodo.org/records/13358976/latest'},
        'as_of': date, 'left_out': sorted(LEFT_OUT), 'countries': countries,
        # [name, country, longitude, latitude, voltages in kV]
        'substations': [[i, code[subs[i]['c']], round(subs[i]['p'][0], 5), round(subs[i]['p'][1], 5), sorted(subs[i]['v'])] for i in ids],
        # [name, 0 for AC and 1 for DC, kV, circuits (AC) or MW (DC), km, 1 for a cable, countries at both ends, substations at both ends (null where lines meet or branch), encoded polyline]
        'lines': [[r['line_id' if kind == 'ac' else 'link_id'], int(kind == 'dc'), int(float(r['voltage'])), int(float(r['circuits' if kind == 'ac' else 'p_nom'])), round(float(r['length']) / 1000, 1),
                   int(r['underground'] == 't'), [code[e['country']] for e in ends], [at.get(stem(r[k])) for k in ('bus0', 'bus1')], packed(simple(points(r['geometry'])))] for kind, r, ends in lines],
    }
    OUT.write_text(json.dumps(out, separators=(',', ':'), ensure_ascii=False), encoding='utf-8')
    print(len(lines), 'lines', dropped, 'left out', len(ids), 'substations', round(OUT.stat().st_size / 1e6, 2), 'MB')


if __name__ == '__main__':
    main(*sys.argv[1:4])
