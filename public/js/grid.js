// The grid behind a section: fine lines with small crosses at the main junctions. The lines darken around the pointer, squares light up
// under it and fade out, and now and then a pulse of current runs along the lines in the colour of a power source.
export function makeGrid(host) {
  const box = document.createElement('div'), base = document.createElement('canvas'), top = document.createElement('canvas');
  box.className = 'gridlines';
  box.setAttribute('aria-hidden', 'true');
  box.append(base, top);
  host.prepend(box);
  const g = top.getContext('2d'), css = getComputedStyle(document.documentElement);
  const COLORS = ['wind', 'nuclear', 'solar', 'hydro', 'gas'].map((f) => css.getPropertyValue(`--f-${f}`).trim());
  const FADE = 900, MAIN = 4, GLOW = 230; // ms for a square to fade, squares between main lines, reach of the pointer's light
  const TAIL = 3.2, SPEED = 0.0062; // length of a pulse in squares, and squares per ms
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lit = new Map(); // "col,row" -> { col, row, at, peak }
  let size = 40, w = 0, h = 0, ox = 0, cols = 0, rows = 0, here = '', mouse = null, glow = 0, frame = 0, last = 0, seen = true;
  let pulses = [], next = 600, color = 0;

  const X = (c) => ox + c * size + 0.5, Y = (r) => r * size + 0.5;
  const lines = (c, every, off) => {
    c.beginPath();
    for (let i = 0; i <= cols; i++) if ((i % MAIN === off) === every) { c.moveTo(X(i), 0); c.lineTo(X(i), h); }
    for (let i = 0; i <= rows; i++) if ((i % MAIN === 0) === every) { c.moveTo(0, Y(i)); c.lineTo(w, Y(i)); }
    c.stroke();
  };

  // What never moves is drawn once.
  let off = 0;
  function drawBase() {
    const c = base.getContext('2d');
    c.clearRect(0, 0, w, h);
    c.strokeStyle = '#f3f3f3'; lines(c, false, off);
    c.strokeStyle = '#e6e6e6'; lines(c, true, off);
    c.strokeStyle = '#b5b5b5';
    c.beginPath();
    for (let i = off; i <= cols; i += MAIN) for (let r = MAIN; r <= rows; r += MAIN) {
      c.moveTo(X(i) - 4, Y(r)); c.lineTo(X(i) + 4, Y(r)); c.moveTo(X(i), Y(r) - 4); c.lineTo(X(i), Y(r) + 4);
    }
    c.stroke();
  }

  // A pulse is a path from junction to junction: mostly straight on, sometimes round a corner.
  function launch() {
    const across = Math.random() < 0.6, dir = Math.random() < 0.5 ? 1 : -1;
    let x = across ? (dir > 0 ? 0 : cols) : Math.floor(Math.random() * cols), y = across ? 1 + Math.floor(Math.random() * rows * 0.75) : dir > 0 ? 0 : rows;
    let dx = across ? dir : 0, dy = across ? 0 : dir;
    const path = [[x, y]];
    for (let k = 0; k < 90 && x >= 0 && x <= cols && y >= 0 && y <= rows; k++) {
      if (k > 1 && Math.random() < 0.16) { const s = Math.random() < 0.5 ? 1 : -1; [dx, dy] = dx ? [0, s] : [s, 0]; }
      x += dx; y += dy; path.push([x, y]);
    }
    pulses.push({ path, at: 0, color: COLORS[color++ % COLORS.length] });
  }
  const along = (path, d) => { const i = Math.min(path.length - 2, Math.floor(d)), f = Math.min(1, d - i), [a, b] = [path[i], path[i + 1]]; return [X(a[0] + (b[0] - a[0]) * f), Y(a[1] + (b[1] - a[1]) * f)]; };
  function drawPulse(p) {
    const end = p.path.length - 1, STEPS = 16;
    g.strokeStyle = p.color; g.lineWidth = 1.5; g.lineCap = 'butt';
    for (let i = 0; i < STEPS; i++) {
      const a = p.at - (TAIL * (i + 1)) / STEPS, b = p.at - (TAIL * i) / STEPS;
      if (b <= 0 || a >= end) continue;
      g.globalAlpha = 0.85 * (1 - i / STEPS) ** 1.6;
      const from = Math.max(0, a), to = Math.min(end, b);
      g.beginPath(); g.moveTo(...along(p.path, from));
      if (Math.floor(from) !== Math.floor(to)) g.lineTo(...along(p.path, Math.floor(to))); // keep corners square
      g.lineTo(...along(p.path, to)); g.stroke();
    }
    if (p.at < end) { const [x, y] = along(p.path, p.at); g.globalAlpha = 0.9; g.fillStyle = p.color; g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill(); }
    g.globalAlpha = 1; g.lineWidth = 1;
  }

  function draw(now) {
    frame = 0;
    const dt = Math.min(50, last ? now - last : 16);
    last = now;
    g.clearRect(0, 0, w, h);
    for (const [k, c] of lit) {
      const left = k === here ? 1 : 1 - (now - c.at) / FADE;
      if (left <= 0) { lit.delete(k); continue; }
      g.fillStyle = `rgba(10, 10, 10, ${(c.peak * left * left).toFixed(4)})`;
      g.fillRect(X(c.col), Y(c.row), size, size);
    }
    glow = still ? (mouse && here ? 1 : 0) : Math.max(0, Math.min(1, glow + (here ? dt : -dt) / 250));
    if (glow && mouse) {
      const f = g.createRadialGradient(...mouse, 0, ...mouse, GLOW);
      f.addColorStop(0, `rgba(10, 10, 10, ${0.3 * glow})`); f.addColorStop(1, 'rgba(10, 10, 10, 0)');
      g.strokeStyle = f; lines(g, true, off); lines(g, false, off);
    }
    if (!still) {
      next -= dt;
      if (next <= 0 && pulses.length < (w < 700 ? 2 : 5)) { launch(); next = 500 + Math.random() * 900; }
      pulses = pulses.filter((p) => (p.at += dt * SPEED) - TAIL < p.path.length - 1);
      pulses.forEach(drawPulse);
    }
    if (seen && (!still || lit.size > (lit.has(here) ? 1 : 0))) wake(); else last = 0;
  }
  const wake = () => { frame ||= requestAnimationFrame(draw); };
  const light = (col, row, peak) => {
    const k = `${col},${row}`, old = lit.get(k);
    lit.set(k, { col, row, at: performance.now(), peak: Math.max(peak, old?.peak ?? 0) });
    return k;
  };

  host.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const b = box.getBoundingClientRect();
    mouse = [e.clientX - b.left, e.clientY - b.top];
    const col = Math.floor((mouse[0] - ox) / size), row = Math.floor(mouse[1] / size);
    if (`${col},${row}` !== here) {
      if (lit.has(here)) lit.get(here).at = performance.now(); // the square just left starts fading now
      here = light(col, row, 0.07);
    }
    wake();
  });
  host.addEventListener('pointerleave', () => { if (lit.has(here)) lit.get(here).at = performance.now(); here = ''; wake(); });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) wake(); }).observe(host);

  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio || 1);
    w = box.clientWidth; h = box.clientHeight; size = w < 700 ? 32 : 40;
    ox = Math.round((w / 2) % size) - size; // centred, so both edges match
    cols = Math.ceil((w - ox) / size); rows = Math.ceil(h / size); off = Math.round((w / 2 - ox) / size) % MAIN;
    for (const c of [base, top]) { c.width = w * d; c.height = h * d; c.getContext('2d').setTransform(d, 0, 0, d, 0, 0); }
    lit.clear(); here = ''; pulses = [];
    drawBase(); wake();
  }).observe(box);
}
