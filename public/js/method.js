// How an estimate was made, in the figures it was made from: what was published, the share it was given, and the sum.
import { esc } from '/js/coverage.js?v=3';

const OF = { thermal: 'thermal plants', renewable: 'renewables', rest: 'all its other plants', total: 'all plants', other: 'independent producers' };
const link = (s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name.replace(/ \(yearly shares\)$/, ''))}</a>`;
const pct = (x) => `${+(x * 100).toFixed(2)}%`;
const part = (x, all) => { const [name, by] = all >= 1e5 ? ['TWh', 1e3] : ['GWh', 1], num = (v) => (v / by).toLocaleString('en-GB', { maximumFractionDigits: v / by < 100 ? 1 : 0 }); return [num(x), num(all), name]; };
const fine = (x) => x.toLocaleString('en-GB', Math.abs(x) < 0.1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: Math.abs(x) >= 1000 ? 0 : Math.abs(x) >= 100 ? 1 : Math.abs(x) >= 10 ? 2 : 3 }); // finer than in the table, so that the sum can be checked
const said = (note, f) => (typeof note === 'string' ? note : note?.[f]); // one note for all fuels, or one each
const date = (k) => (k.length === 4 ? k : new Date(`${k}-15`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }));
const span = (from) => from.split('/').map(date).join(' – ');
const rows = (list, sources) => { const by = [...new Map(sources.map((s) => [s.name, s])).values()]; return `<h3>Estimated</h3><dl>${list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}<p>Source${by.length > 1 ? 's' : ''}: ${by.map(link).join(', ')}</p></dl>`; };

// Whether any of a figure from "from" to "to" was estimated: an estimate that only fills in for readings not out yet leaves the others as measured.
export const guessed = (methods, f, from = -Infinity, to = Infinity) => { const m = (methods || []).filter((x) => !x.fuels || x.fuels.includes(f)); return !m.length || m.some(({ forecast: F }) => !F || F.t.some((t, i) => F.mw[i] > 0 && Date.parse(t) >= from && Date.parse(t) < to)); };

// d: what power() gave. f: the fuel, and v its figure from "from" to "to". base: the published figures for that time. u: the unit.
export function explain({ d, f, v, base, from, to, u, energy, name, by, month }) {
  const found = d.est_method?.filter((x) => x.fuels.includes(f)) || [], some = found.filter((x) => base[x.of]), m = some[0] || found[0], fuel = name.toLowerCase(), num = (x) => fine(x / u.by), n = (x) => `${num(x)} ${u.name}`;
  if (!m) return rows([], d.est_sources || []);
  if (m.forecast) { // Germany's and Estonia's solar
    const F = m.forecast, at = F.t.map(Date.parse), got = F.mw.filter((_, i) => at[i] >= from && at[i] < to), steps = d.t.filter((t) => t >= from && t < to).length, part = got.reduce((a, x) => a + x, 0) * (energy ? (F.resolution === 'PT1H' ? 1 : 0.25) : 1 / (steps || 1));
    if (F.before) { // Germany while TenneT has not reported
      const past = F.before.filter((_, i) => at[i] >= from && at[i] < to).reduce((a, x) => a + x, 0) * (energy ? 0.25 : 1 / (steps || 1)), rate = past ? part / past : 1;
      return rows([['Measured', `${n(v - part)}${got.length === steps ? ' in the areas of 50Hertz, Amprion and TransnetBW' : ''}`],
        ['TenneT', `${num(past)} at the same time the day before${Math.abs(rate - 1) < 5e-5 ? '' : ` × ${pct(rate)}, as the other areas moved since`} = ${n(part)}<br>Its own figure comes about once a day`],
        ['Estimate', `${num(v - part)} + ${num(part)} = <b>${n(v)}</b>`]], [...by, ...m.sources]);
    }
    return rows([['Measured', F.text ? n(Math.abs(v - part) < v * 1e-3 ? 0 : v - part) : `${n(v - part)} in the areas of 50Hertz, TenneT and TransnetBW`],
      [F.label || 'Forecast', `${n(part)} ${F.text || "in Amprion's area: its own forecast, until its measured solar is out a day or two later"}`],
      ['Estimate', `${num(Math.abs(v - part) < v * 1e-3 ? 0 : v - part)} + ${num(part)} = <b>${n(v)}</b>`]], [...by, ...m.sources]);
  }
  const whole = some.length > 1 ? some.reduce((a, x) => a + base[x.of], 0) : base[m.of], own = m.of !== f && base[f] != null ? base[f] : 0, share = whole ? (v - own) / whole : 0;
  const keys = [...new Set(d.t.filter((t) => t >= from && t < to).map((t) => month(t).slice(0, m.per === 'year' ? 4 : 7)))].filter((k) => m.shares[k]).sort(), used = keys.map((k) => m.shares[k]);
  const late = keys.filter((k) => m.shares[k].from !== k), same = new Set(used.map((x) => x.from)).size === 1, one = same && some.length < 2 && used[0], [mine, sum, unit] = one ? part(one.gwh[f], Object.values(one.gwh).reduce((a, x) => a + x, 0)) : [];
  const gaps = late.reduce((a, k) => { const g = a.at(-1); if (g && keys.indexOf(g.at(-1)) === keys.indexOf(k) - 1 && m.shares[g[0]].from === m.shares[k].from) g.push(k); else a.push([k]); return a; }, []); // stretches without shares of their own
  const why = m.fuels.length === 1 ? `Taken as all ${fuel}, the main fuel of these plants`
    : one ? `${pct(share)} ${fuel}: ${mine} of ${sum} ${unit} in ${span(one.from)}${late.length ? `, the ${late[0] < one.from.split('/')[0] ? 'first' : 'latest'} ${m.per === 'year' ? 'year' : 'twelve months'} out` : ''}${said(one.note, f) ? `<br>${mine} ${unit} = ${esc(said(one.note, f))}` : ''}`
      : `${pct(share)} ${fuel} on average, with each ${m.per}'s own share${gaps.map((ks) => { const { from } = m.shares[ks[0]]; return `<br>${ks[0] > from.split('/').at(-1) ? 'Not out yet' : 'No figures'} for ${ks.length > 1 ? `${date(ks[0])} – ${date(ks.at(-1))}` : date(ks[0])}: uses ${span(from)}`; }).join('')}`;
  return rows([['Published', `${some.length > 1 ? `${n(whole)} from ${some.map((x) => OF[x.of]).join(' or ')}, as one figure a month` : `${n(whole)} from ${OF[m.of]}, as one figure`}${own ? `, and ${n(own)} of ${fuel}` : ''}`],
    ['Share', `${why}${m.fuels.length > 1 ? `<br>Same share all ${m.per}` : ''}`],
    ['Estimate', `${own ? `${num(own)} + ` : ''}${num(whole)} × ${pct(share)} = <b>${n(v)}</b>`]], [...by, ...m.sources]);
}
