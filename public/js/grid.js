// A pale grid behind a section. Squares light up under the pointer and fade away behind it.
export function makeGrid(host) {
  const canvas = document.createElement('canvas');
  canvas.className = 'gridlines';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);
  const g = canvas.getContext('2d');
  const FADE = 900; // ms for a square to fade out
  const lit = new Map(); // "col,row" -> { col, row, at, peak }
  let size = 56, w = 0, h = 0, ox = 0, here = '', frame = 0;

  function draw(now = performance.now()) {
    frame = 0;
    g.clearRect(0, 0, w, h);
    for (const [k, c] of lit) {
      const left = k === here ? 1 : 1 - (now - c.at) / FADE;
      if (left <= 0) { lit.delete(k); continue; }
      g.fillStyle = `rgba(10, 10, 10, ${(c.peak * left * left).toFixed(4)})`;
      g.fillRect(ox + c.col * size, c.row * size, size, size);
    }
    g.strokeStyle = '#e9e9e9';
    g.beginPath();
    for (let x = ox; x <= w; x += size) { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h); }
    for (let y = size; y <= h; y += size) { g.moveTo(0, y + 0.5); g.lineTo(w, y + 0.5); }
    g.stroke();
    if (lit.size > (lit.has(here) ? 1 : 0)) wake(); // only runs while something is fading
  }
  const wake = () => { frame ||= requestAnimationFrame(draw); };
  const light = (col, row, peak) => {
    const k = `${col},${row}`, old = lit.get(k);
    lit.set(k, { col, row, at: performance.now(), peak: Math.max(peak, old?.peak ?? 0) });
    return k;
  };

  host.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const b = canvas.getBoundingClientRect();
    const col = Math.floor((e.clientX - b.left - ox) / size), row = Math.floor((e.clientY - b.top) / size);
    if (`${col},${row}` === here) return;
    if (lit.has(here)) lit.get(here).at = performance.now(); // the square just left starts fading now
    here = light(col, row, 0.1);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (Math.random() < 0.5) light(col + dx, row + dy, 0.035);
    wake();
  });
  host.addEventListener('pointerleave', () => { if (lit.has(here)) lit.get(here).at = performance.now(); here = ''; wake(); });

  new ResizeObserver(() => {
    const d = devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight; size = w < 700 ? 44 : 56;
    ox = Math.round((w / 2) % size) - size; // centred, so both edges match
    canvas.width = w * d; canvas.height = h * d;
    g.setTransform(d, 0, 0, d, 0, 0);
    lit.clear(); here = '';
    draw();
  }).observe(canvas);
}
