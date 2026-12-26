// The still grid behind a section: fine lines, with small crosses where the main lines meet.
export function makeGrid(host) {
  const canvas = document.createElement('canvas');
  canvas.className = 'gridlines';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);
  const MAIN = 4; // squares between main lines
  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight, size = w < 700 ? 32 : 40;
    const ox = Math.round((w / 2) % size) - size; // centred, so both edges match
    const cols = Math.ceil((w - ox) / size), rows = Math.ceil(h / size), off = Math.round((w / 2 - ox) / size) % MAIN;
    const X = (i) => ox + i * size + 0.5, Y = (i) => i * size + 0.5;
    canvas.width = w * d; canvas.height = h * d;
    const g = canvas.getContext('2d');
    g.scale(d, d);
    for (const main of [false, true]) {
      g.strokeStyle = main ? '#e6e6e6' : '#f3f3f3';
      g.beginPath();
      for (let i = 0; i <= cols; i++) if ((i % MAIN === off) === main) { g.moveTo(X(i), 0); g.lineTo(X(i), h); }
      for (let i = 0; i <= rows; i++) if ((i % MAIN === 0) === main) { g.moveTo(0, Y(i)); g.lineTo(w, Y(i)); }
      g.stroke();
    }
    g.strokeStyle = '#b5b5b5';
    g.beginPath();
    for (let i = off; i <= cols; i += MAIN) for (let r = MAIN; r <= rows; r += MAIN) {
      g.moveTo(X(i) - 4, Y(r)); g.lineTo(X(i) + 4, Y(r)); g.moveTo(X(i), Y(r) - 4); g.lineTo(X(i), Y(r) + 4);
    }
    g.stroke();
  }).observe(canvas);
}
