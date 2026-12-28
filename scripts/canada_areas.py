"""Adds the outlines of Canada's provinces and territories to public/data/areas.json.

    python scripts/canada_areas.py

Source: Statistics Canada, 2021 cartographic boundary files, read from its map service (Statistics Canada Open Licence).
Run it again after build-areas.py, which writes the file without Canada.
"""
import concurrent.futures
import json
import pathlib
import urllib.parse
import urllib.request

FILE = pathlib.Path(__file__).resolve().parent.parent / 'public/data/areas.json'
SERVICE = 'https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer/0/query'
CODES = {'10': 'NL', '11': 'PE', '12': 'NS', '13': 'NB', '24': 'QC', '35': 'ON', '46': 'MB', '47': 'SK', '48': 'AB', '59': 'BC', '60': 'YT', '61': 'NT', '62': 'NU'}


def size(ring):  # square degrees
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))) / 2


def read(code):
    north = code in ('60', '61', '62')
    q = {'where': f"PRUID='{code}'", 'outFields': 'PRUID', 'outSR': '4326', 'returnGeometry': 'true', 'geometryPrecision': '3', 'maxAllowableOffset': '0.04' if north else '0.008' if code in ('11', '12', '13') else '0.02', 'f': 'geojson'}
    req = urllib.request.Request(f'{SERVICE}?{urllib.parse.urlencode(q)}', headers={'User-Agent': 'GridTrackr/0.1 (+https://gridtrackr.com)'})
    with urllib.request.urlopen(req, timeout=60) as r:
        g = json.load(r)['features'][0]['geometry']
    least = 0.05 if north else 0.002 if code in ('11', '12', '13') else 0.01  # smaller islands and lakes are left out
    polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    polys = [[[[round(x, 3), round(y, 3)] for x, y in ring] for k, ring in enumerate(p) if k == 0 or size(ring) > least] for p in polys if size(p[0]) > least]
    zone = f'CA-{CODES[code]}'
    print(zone, len(polys), 'parts', sum(len(r) for p in polys for r in p), 'points')
    return {'type': 'Feature', 'properties': {'country': 'CA', 'zone': zone}, 'geometry': {'type': 'MultiPolygon', 'coordinates': polys}}


if __name__ == '__main__':
    data = json.loads(FILE.read_text(encoding='utf-8'))
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        new = list(pool.map(read, CODES))
    data['features'] = [f for f in data['features'] if f['properties']['country'] != 'CA'] + new
    FILE.write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8', newline='\n')
    print(FILE.stat().st_size // 1000, 'kB')
