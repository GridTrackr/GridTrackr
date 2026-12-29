"""Builds public/data/areas.json: the outlines the map colours in, one feature per zone.

Input (Natural Earth, public domain, https://github.com/nvkelso/natural-earth-vector, folder geojson):
  ne_10m_admin_0_map_units.geojson and ne_10m_admin_1_states_provinces.geojson

    python -I scripts/build-areas.py map_units.geojson admin_1.geojson public/data/areas.json
    python -I scripts/build-areas.py map_units.geojson admin_1.geojson public/data/areas.json MX,TH   (only these countries)

Only the parts a grid operator's data covers are included: mainland France (Corsica and the overseas places on their own),
the lower 48 US states, Australia without the Northern Territory, Cyprus without the north, Ecuador without the Galápagos. Coasts are generous on purpose, because the map draws its own water on top.
"""
import json
import sys

UNITS = {'France': ('FR', 'FR'), 'Belgium': ('BE', 'BE'), 'Ireland': ('IE', 'IE'), 'Germany': ('DE', 'DE'), 'Luxembourg': ('LU', 'LU'), 'Finland': ('FI', 'FI'), 'Taiwan': ('TW', 'TW'),
         'United States of America': ('US', 'US'), 'England': ('GB', 'GB-GBN'), 'Scotland': ('GB', 'GB-GBN'), 'Wales': ('GB', 'GB-GBN'),
         'Northern Ireland': ('GB', 'GB-NIR'), 'Uruguay': ('UY', 'UY'), 'Peru': ('PE', 'PE'), 'Croatia': ('HR', 'HR'), 'Cyprus': ('CY', 'CY'), 'Akrotiri Sovereign Base Area': ('CY', 'CY'), 'Dhekelia Sovereign Base Area': ('CY', 'CY'), 'Réunion': ('RE', 'RE'), 'Reunion': ('RE', 'RE'), 'Guadeloupe': ('GP', 'GP'), 'French Guiana': ('GF', 'GF'), 'Martinique': ('MQ', 'MQ')}
# Belgium's three regions are separate map units
UNITS |= {k: ('BE', 'BE') for k in ('Flemish Region', 'Walloon Region', 'Brussels Capital Region', 'Flemish', 'Walloon', 'Brussels')}
UNITS |= {'Estonia': ('EE', 'EE'), 'Lithuania': ('LT', 'LT'), 'Poland': ('PL', 'PL'), 'Czechia': ('CZ', 'CZ'), 'Hungary': ('HU', 'HU'), 'Slovenia': ('SI', 'SI'), 'Romania': ('RO', 'RO'),
          'Bulgaria': ('BG', 'BG'), 'Greece': ('GR', 'GR'), 'India': ('IN', 'IN'), 'Bangladesh': ('BD', 'BD'), 'Georgia': ('GE', 'GE'), 'Aland': ('AX', 'AX'), **{k: (v, v) for k, v in {'Latvia': 'LV', 'Costa Rica': 'CR', 'Bolivia': 'BO', 'Guatemala': 'GT', 'Barbados': 'BB', 'Ecuador': 'EC', 'Panama': 'PA', 'Nicaragua': 'NI', 'Turkey': 'TR', 'Mongolia': 'MN', 'Sri Lanka': 'LK', 'South Korea': 'KR', 'Kosovo': 'XK'}.items()}, 'Ajaria': ('GE', 'GE'), 'Moldova': ('MD', 'MD'), **{k: ('BA', 'BA') for k in ('Bosnia and Herzegovina', 'Republic Srpska', 'Brcko District')}}
UNITS |= {'Nigeria': ('NG', 'NG'), 'Thailand': ('TH', 'TH'), 'Dominican Republic': ('DO', 'DO'), 'Puerto Rico': ('PR', 'PR'), 'Faroe Islands': ('FO', 'FO')}
# Africa and Asia, December 2026
UNITS |= {k: (v, v) for k, v in {'Japan': 'JP', 'Singapore': 'SG', 'Kazakhstan': 'KZ', 'Baykonur Cosmodrome': 'KZ', 'Tajikistan': 'TJ', 'Malaysia': 'MY', 'South Africa': 'ZA', 'Botswana': 'BW', 'Hong Kong S.A.R.': 'HK', 'Brunei': 'BN', 'Pakistan': 'PK', 'Ghana': 'GH', 'Kenya': 'KE', 'Mauritius': 'MU', 'Namibia': 'NA', 'Vietnam': 'VN', 'China': 'CN', 'Tunisia': 'TN', 'Myanmar': 'MM', 'Bhutan': 'BT', 'Macao S.A.R': 'MO', 'Senegal': 'SN', 'Lesotho': 'LS', 'Zimbabwe': 'ZW', 'Uganda': 'UG', 'Madagascar': 'MG', 'Egypt': 'EG', 'Armenia': 'AM', 'Oman': 'OM', 'Burkina Faso': 'BF', 'Qatar': 'QA', 'Philippines': 'PH'}.items()}
# The rest of Europe, December 2026. Spain and Portugal without their islands, as their grid operators count them.
UNITS |= {k: (v, v) for k, v in {'Albania': 'AL', 'Austria': 'AT', 'Spain': 'ES', 'Moldova': 'MD', 'Montenegro': 'ME', 'North Macedonia': 'MK', 'Malta': 'MT', 'Netherlands': 'NL', 'Portugal': 'PT', 'Switzerland': 'CH',
                                 'Serbia': 'RS', 'Vojvodina': 'RS', 'Slovakia': 'SK', 'Kosovo': 'XK'}.items()}
STATES = {'New South Wales': 'AU-NSW1', 'Australian Capital Territory': 'AU-NSW1', 'Jervis Bay Territory': 'AU-NSW1', 'Queensland': 'AU-QLD1',
          'Victoria': 'AU-VIC1', 'South Australia': 'AU-SA1', 'Tasmania': 'AU-TAS1', 'Western Australia': 'AU-WA',
          'Nordjylland': 'DK1', 'Midtjylland': 'DK1', 'Syddanmark': 'DK1', 'Hovedstaden': 'DK2', 'Sjaælland': 'DK2', 'Sjælland': 'DK2'}
# The Norwegian and Swedish bidding zones do not follow the counties exactly, so these borders are approximate.
STATES |= {f'NO-{s}': z for z, v in {'NO1': '01 02 03 04 05 06', 'NO2': '07 08 09 10 11', 'NO3': '15 16 17', 'NO4': '18 19 20', 'NO5': '12 14'}.items() for s in v.split()}
STATES |= {f'SE-{s}': z for z, v in {'SE1': 'BD', 'SE2': 'AC Z Y X', 'SE3': 'W S O C AB D E I U F T N', 'SE4': 'H K M G'}.items() for s in v.split()}
# Brazil's subsystems follow the states, by their ISO code
STATES |= {f'BR-{s}': z for z, v in {'BR-N': 'AM AP PA TO MA RR', 'BR-NE': 'PI CE RN PB PE AL SE BA', 'BR-S': 'PR SC RS', 'BR-SE': 'ES MG RJ SP GO DF MT MS AC RO'}.items() for s in v.split()}
STATES |= {f'NZ-{s}': 'NZ-N' if s in 'AUK WKO WGN MWT TKI NTL BOP GIS HKB' else 'NZ-S' for s in 'AUK WKO WGN MWT TKI NTL BOP GIS HKB STL MBH NSN TAS WTC OTA CAN'.split()}
# Mexico's nine control regions, by the states they mainly cover; a few run a little across a state border
MEXICO = {'BCA': ['Baja California'], 'BCS': ['Baja California Sur'], 'NOR': ['Sonora', 'Sinaloa'], 'NTE': ['Chihuahua', 'Durango'], 'NES': ['Coahuila', 'Nuevo León', 'Tamaulipas'],
          'OCC': ['Nayarit', 'Jalisco', 'Colima', 'Michoacán', 'Guanajuato', 'Querétaro', 'Aguascalientes', 'Zacatecas', 'San Luis Potosí'], 'CEN': ['México', 'Morelos', 'Hidalgo', 'Distrito Federal'],
          'ORI': ['Veracruz', 'Puebla', 'Tlaxcala', 'Guerrero', 'Oaxaca', 'Chiapas', 'Tabasco'], 'PEN': ['Campeche', 'Yucatán', 'Quintana Roo']}
STATES |= {f'MX {s}': f'MX-{z}' for z, v in MEXICO.items() for s in v}
# Italy's market zones since 2021, made of whole regions (ARERA 103/2019: Umbria with the Centre-South, Calabria on its own)
ITALY = {'IT-NORD': ["Valle d'Aosta", 'Piemonte', 'Liguria', 'Lombardia', 'Trentino-Alto Adige', 'Veneto', 'Friuli-Venezia Giulia', 'Emilia-Romagna'], 'IT-CNOR': ['Toscana', 'Marche'],
         'IT-CSUD': ['Umbria', 'Lazio', 'Abruzzo', 'Campania'], 'IT-SUD': ['Molise', 'Apulia', 'Basilicata'], 'IT-CALA': ['Calabria'], 'IT-SICI': ['Sicily'], 'IT-SARD': ['Sardegna']}
KEEP = {'US': (-126, 24, -66, 50), 'FR': (-6, 41, 10, 52), 'AU': (112, -45, 155, -9), 'BR': (-75, -34.5, -34, 6), 'NZ': (166, -47.5, 179, -34), 'EC': (-82, -6, -75, 2), 'CR': (-86.5, 8, -82, 12)}  # lon/lat box; parts outside are left out


def simplify(p, tol):
    """Douglas-Peucker, without recursion."""
    keep, stack = {0, len(p) - 1}, [(0, len(p) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = p[a], p[b]
        dx, dy = x2 - x1, y2 - y1
        n = dx * dx + dy * dy
        far, at = 0, None
        for i in range(a + 1, b):
            t = max(0, min(1, ((p[i][0] - x1) * dx + (p[i][1] - y1) * dy) / n)) if n else 0
            d = (p[i][0] - x1 - t * dx) ** 2 + (p[i][1] - y1 - t * dy) ** 2
            if d > far:
                far, at = d, i
        if far > tol * tol:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [p[i] for i in sorted(keep)]


def merge(parts, tol):
    """One outline per zone out of many provinces: { zone: [ring, ...] } in, { zone: [[outer, hole, ...], ...] } out. Borders between zones are thinned out once, so both sides fit."""
    edges = {}  # directed edge: its zone. An edge that comes back the other way lies between two provinces.
    for z, rings in parts.items():
        for ring in rings:
            q = [tuple(round(c, 6) for c in x[:2]) for x in ring]
            edges |= {(a, b): z for a, b in zip(q, q[1:]) if a != b}
    out = {}
    for z in parts:
        go = {}
        for (a, b), y in edges.items():
            if y == z and edges.get((b, a)) != z:
                go.setdefault(a, []).append(b)
        rings = []
        while go:
            start = at = next(iter(go))
            ring = [at]
            while True:
                to = go[at].pop()
                if not go[at]:
                    del go[at]
                ring.append(to)
                at = to
                if at == start or at not in go:
                    break
            if ring[-1] != ring[0]:
                raise SystemExit(f'{z}: an outline does not close at {at}')
            rings.append(ring)
        done = []
        for ring in rings:
            side = [edges.get((b, a)) for a, b in zip(ring, ring[1:])]  # the zone on the other side of each edge
            cuts = [i for i in range(len(side)) if side[i] != side[i - 1]] or [0, len(side) // 2]
            ring = ring[:-1]
            turn = ring[cuts[0]:] + ring[:cuts[0]]
            marks, thin = [c - cuts[0] for c in cuts] + [len(turn)], []
            for a, b in zip(marks, marks[1:]):
                arc = (turn + turn[:1])[a:b + 1]
                back = arc[0] > arc[-1]
                arc = simplify(arc[::-1] if back else arc, tol)
                thin += (arc[::-1] if back else arc)[:-1]
            thin = [[round(x, 3), round(y, 3)] for x, y in thin + thin[:1]]
            if len(thin) >= 4:
                done.append(thin)
        area = lambda r: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:])) / 2
        big = max(done, key=lambda r: abs(area(r)))
        outer = [r for r in done if area(r) * area(big) > 0]
        inside = lambda pt, r: sum((a[1] > pt[1]) != (b[1] > pt[1]) and pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0] for a, b in zip(r, r[1:])) % 2
        polys = [[r] for r in outer]
        for h in done:
            if area(h) * area(big) < 0:
                next((p for p in polys if inside(h[0], p[0])), polys[0]).append(h)
        out[z] = polys
    return out


def main(units, states, dst, only=''):
    zones, seen = {}, set()

    def add(country, zone, geom):
        for poly in geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]:
            lon, lat = poly[0][0][:2]
            box = KEEP.get(country)
            if box and not (box[0] <= lon <= box[2] and box[1] <= lat <= box[3]):
                continue
            if country == 'ES' and (lat < 35.95 or (lon > 1 and lat < 40.2)):  # the Canaries, Ceuta, Melilla and the Balearics
                continue
            rings = []
            for r in poly:
                s = [[round(x, 3), round(y, 3)] for x, y in simplify([q[:2] for q in r], 0.01 if country in 'US AU BR IN MX CN KZ JP PH VN MM MY ZA PK NA BW KE EG MG OM TN SN BF GH UG ZW TJ'.split() else 0.004)]
                if len(s) >= 4:
                    rings.append(s)
            if rings:
                corsica = country == 'FR' and lon > 8.4 and lat < 43.2
                zones.setdefault(('COR', 'COR') if corsica else (country, zone), []).append(rings)

    for f in json.load(open(units, encoding='utf-8'))['features']:
        p = f['properties']
        name = next((p[k] for k in ('GEOUNIT', 'SUBUNIT', 'NAME') if p.get(k) in UNITS), None)
        if name:
            seen.add(name)
            add(*UNITS[name], f['geometry'])
    for f in json.load(open(states, encoding='utf-8'))['features']:
        p = f['properties']
        if p['iso_a2'] in ('AU', 'DK', 'BR', 'NZ', 'NO', 'SE', 'MX'):
            z = STATES.get(f"{p['iso_a2']} {p['name']}") or STATES.get(p['name']) or STATES.get(p['iso_3166_2'])
            print(p['iso_a2'], p['name'], '->', z)
            if z:
                add(p['iso_a2'], z, f['geometry'])
    regions, parts = {r: z for z, v in ITALY.items() for r in v}, {}
    for f in json.load(open(states, encoding='utf-8'))['features']:
        if f['properties']['iso_a2'] == 'IT':
            g = f['geometry']
            for poly in g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]:
                parts.setdefault(regions[f['properties']['region']], []).extend(poly)
    for z, polys in merge(parts, 0.004).items():
        zones[('IT', z)] = polys
    print('units found:', sorted(seen))
    out = [{'type': 'Feature', 'properties': {'country': c, 'zone': z}, 'geometry': {'type': 'MultiPolygon', 'coordinates': m}} for (c, z), m in zones.items()]
    if only:  # the other outlines stay as they are
        out = [f for f in json.load(open(dst, encoding='utf-8'))['features'] if f['properties']['country'] not in only.split(',')] + [f for f in out if f['properties']['country'] in only.split(',')]
    json.dump({'type': 'FeatureCollection', 'features': out}, open(dst, 'w', encoding='utf-8'), separators=(',', ':'))
    print({z: len(m) for (c, z), m in zones.items()})


if __name__ == '__main__':
    main(*sys.argv[1:])
