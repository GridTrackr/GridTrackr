// The transmission grid from OpenStreetMap (data/grid.json, made by scripts/grid.py). The map and /api/grid both read it through here.
// The file is under the ODbL and stands on its own: nothing in it refers to our power figures.
export function unpack(s) { // an encoded polyline, as [longitude, latitude]
  const out = [], at = [0, 0];
  for (let i = 0; i < s.length;) {
    for (const k of [0, 1]) {
      let v = 0, shift = 0, b;
      do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << shift; shift += 5; } while (b >= 32);
      at[k] += v & 1 ? ~(v >> 1) : v >> 1;
    }
    out.push([at[1] / 1e5, at[0] / 1e5]);
  }
  return out;
}
const point = ([id, c, x, y, kv], g) => ({ type: 'Feature', properties: { kind: 'substation', id, country: g.countries[c], voltages_kv: kv }, geometry: { type: 'Point', coordinates: [x, y] } });
const line = ([id, dc, kv, n, km, cable, ends, subs, path], g) => ({ type: 'Feature',
  properties: { kind: dc ? 'hvdc' : 'line', id, voltage_kv: kv, ...(dc ? { capacity_mw: n } : { circuits: n }), length_km: km, cable: Boolean(cable), countries: [...new Set(ends.map((c) => g.countries[c]))], substations: subs.map((s) => (s === null ? null : g.substations[s][0])) },
  geometry: { type: 'LineString', coordinates: unpack(path) } });
// GeoJSON of all of it, or of what touches one country, from so many kV.
export function network(g, { country, from = 0 } = {}) {
  const c = country ? g.countries.indexOf(country) : -1;
  const lines = g.lines.filter((l) => (!country || l[6].includes(c)) && l[2] >= from), ends = new Set(lines.flatMap((l) => l[7]));
  return { type: 'FeatureCollection', features: [...lines.map((l) => line(l, g)), ...g.substations.filter((_, i) => ends.has(i)).map((s) => point(s, g))] };
}
