// The front page globe: dots for land, solid shapes for the countries we cover. Plain canvas, no library.
import { get, countries } from '/js/coverage.js';

const RAD = Math.PI / 180;
const INK = { dot: ['#dfe3e4', '#cdd3d5', '#b7bfc2', '#a6afb3'], line: '#eceeef', rim: '#d5d9db', area: '#c3cbce' };

// Points as [sin lat, cos lat, sin lng, cos lng, ...] so that turning the globe is only multiplication.
const pack = (pts) => {
  const o = new Float32Array(pts.length * 2);
  for (let i = 0; i < pts.length; i += 2) o.set([Math.sin(pts[i + 1] * RAD), Math.cos(pts[i + 1] * RAD), Math.sin(pts[i] * RAD), Math.cos(pts[i] * RAD)], i * 2);
  return o;
};

export async function makeGlobe(wrap, { lng, lat, pick }) {
  const data = await get('/data/globe.json');
  const canvas = wrap.querySelector('canvas'), tip = wrap.querySelector('.tip'), g = canvas.getContext('2d');
  const land = pack(data.land.flatMap(([y, n, ...runs]) => {
    const row = [];
    for (let i = 0; i < runs.length; i += 2) for (let k = 0; k < runs[i + 1]; k++) row.push(((runs[i] + k) * 360) / n - 180, y);
    return row;
  }));
  const shapes = Object.entries(data.countries).filter(([id]) => countries[id]).map(([id, rings]) => ({ id, rings: rings.map(pack), path: null }));
  const lines = [];
  for (let x = -180; x < 180; x += 15) lines.push(pack(Array.from({ length: 57 }, (_, i) => [x, -84 + i * 3]).flat()));
  for (let y = -75; y <= 75; y += 15) lines.push(pack(Array.from({ length: 121 }, (_, i) => [i * 3, y]).flat()));

  let w = 0, h = 0, r = 0, cx = 0, cy = 0, over = null, frame = 0;
  let X = 0, Y = 0, Z = 0, sl, cl, sp, cp;
  const aim = () => { sl = Math.sin(lng * RAD); cl = Math.cos(lng * RAD); sp = Math.sin(lat * RAD); cp = Math.cos(lat * RAD); };
  const place = (a, i) => { // sets X, Y on screen and Z towards the viewer
    const s = a[i], c = a[i + 1], sd = a[i + 2] * cl - a[i + 3] * sl, cd = a[i + 3] * cl + a[i + 2] * sl;
    X = c * sd; Y = cp * s - sp * c * cd; Z = sp * s + cp * c * cd;
  };

  function draw() {
    aim();
    g.clearRect(0, 0, w, h);
    // soft shadow, then the ball
    let f = g.createRadialGradient(cx, cy + r * 0.05, r * 0.9, cx, cy + r * 0.05, r * 1.1);
    f.addColorStop(0, 'rgba(20,40,50,0.13)'); f.addColorStop(1, 'rgba(20,40,50,0)');
    g.fillStyle = f; g.fillRect(0, 0, w, h);
    f = g.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    f.addColorStop(0, '#ffffff'); f.addColorStop(0.7, '#fbfcfc'); f.addColorStop(1, '#eef1f2');
    g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fillStyle = f; g.fill();

    g.beginPath();
    for (const l of lines) for (let i = 0, on = false; i < l.length; i += 4) {
      place(l, i);
      if (Z > 0) { if (on) g.lineTo(cx + X * r, cy - Y * r); else g.moveTo(cx + X * r, cy - Y * r); }
      on = Z > 0;
    }
    g.strokeStyle = INK.line; g.lineWidth = 1; g.stroke();

    // dots get paler and smaller towards the edge
    const size = r * 0.0052, paths = INK.dot.map(() => new Path2D());
    for (let i = 0; i < land.length; i += 4) {
      place(land, i);
      if (Z < 0.04) continue;
      const x = cx + X * r, y = cy - Y * r, s = size * (0.45 + 0.55 * Z), p = paths[Math.min(3, Math.floor(Z * 5))];
      p.moveTo(x + s, y); p.arc(x, y, s, 0, 7);
    }
    paths.forEach((p, i) => { g.fillStyle = INK.dot[i]; g.fill(p); });

    g.lineJoin = 'round';
    for (const c of shapes) {
      c.path = null;
      const path = new Path2D();
      for (const ring of c.rings) {
        let front = false; const pts = [];
        for (let i = 0; i < ring.length; i += 4) {
          place(ring, i);
          if (Z > 0) front = true; else { const d = Math.hypot(X, Y) || 1; X /= d; Y /= d; } // behind: slide to the edge
          pts.push(cx + X * r, cy - Y * r);
        }
        if (!front) continue;
        path.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
        path.closePath(); c.path = path;
      }
      if (!c.path) continue;
      g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.stroke(path);
      g.fillStyle = g.strokeStyle = c.color || INK.area;
      g.lineWidth = 0.8; g.stroke(path); g.fill(path);
      if (over === c.id) { g.fillStyle = 'rgba(0,0,0,0.28)'; g.fill(path); }
    }
    g.beginPath(); g.arc(cx, cy, r, 0, 7); g.strokeStyle = INK.rim; g.lineWidth = 1; g.stroke();
  }

  const at = (x, y) => {
    g.lineWidth = 8; // a little slack around small countries
    const k = canvas.width / w;
    return shapes.find((c) => c.path && g.isPointInPath(c.path, x * k, y * k)) || shapes.find((c) => c.path && g.isPointInStroke(c.path, x * k, y * k)) || null;
  };
  const point = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const show = (x, y) => {
    const c = x === undefined ? null : at(x, y);
    if (over !== (c?.id ?? null)) { over = c?.id ?? null; wake(); }
    tip.style.display = c ? 'block' : 'none';
    canvas.style.cursor = c ? 'pointer' : held ? 'grabbing' : 'grab';
    if (!c) return;
    tip.textContent = countries[c.id].name + (countries[c.id].soon ? ', coming soon' : c.note ? ` · ${c.note}` : '');
    tip.style.transform = `translate(${Math.min(x + 14, w - tip.offsetWidth - 8)}px, ${Math.min(y + 14, h - tip.offsetHeight - 8)}px)`;
  };

  // Movement: sways slowly around the starting point until someone takes hold, then glides to a stop when let go.
  const home = lng, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let sway = !still, seen = true, held = null, vx = 0, vy = 0, last = 0, clock = 0, dirty = true;
  const turn = (dx, dy) => { lng -= dx; lat = Math.max(-70, Math.min(80, lat + dy)); dirty = true; };
  const step = (now) => {
    frame = 0;
    const dt = Math.min(50, last ? now - last : 16); last = now;
    if (sway && !over) { clock += dt; lng = home - 38 * Math.sin(clock / 14000); dirty = true; }
    if (!held && (vx || vy)) {
      turn(vx * dt, vy * dt);
      const k = Math.exp(-dt / 320); vx *= k; vy *= k;
      if (Math.hypot(vx, vy) < 0.001) vx = vy = 0;
    }
    if (dirty) { draw(); dirty = false; }
    if (seen && ((sway && !over) || vx || vy)) frame = requestAnimationFrame(step); else last = 0;
  };
  const wake = () => { dirty = true; frame ||= requestAnimationFrame(step); };

  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = point(e);
    if (e.button || Math.hypot(x - cx, y - cy) > r) return;
    held = { x, y, t: e.timeStamp, moved: 0 }; vx = vy = 0; sway = false;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = point(e);
    if (!held) { if (e.pointerType !== 'touch') show(x, y); return; }
    const k = 1 / (r * RAD), dx = (x - held.x) * k, dy = (y - held.y) * k, dt = Math.max(1, e.timeStamp - held.t);
    held.moved += Math.hypot(x - held.x, y - held.y);
    if (held.moved < 5) return;
    show();
    turn(dx, dy);
    vx = 0.7 * (dx / dt) + 0.3 * vx; vy = 0.7 * (dy / dt) + 0.3 * vy;
    Object.assign(held, { x, y, t: e.timeStamp });
    wake();
  });
  const release = (e, click) => {
    if (!held) return;
    const h0 = held; held = null;
    if (h0.moved < 5) { const c = click && at(...point(e)); if (c) pick(c.id); }
    if (still || e.timeStamp - h0.t > 80) vx = vy = 0; // held still before letting go
    canvas.style.cursor = 'grab';
    wake();
  };
  canvas.addEventListener('pointerup', (e) => release(e, true));
  canvas.addEventListener('pointercancel', (e) => release(e, false));
  canvas.addEventListener('pointerleave', () => { if (!held) show(); });

  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) wake(); }).observe(wrap);
  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio || 1);
    w = wrap.clientWidth; h = wrap.clientHeight; r = Math.min(w, h) * 0.43; cx = w / 2; cy = h / 2;
    canvas.width = w * d; canvas.height = h * d;
    g.setTransform(d, 0, 0, d, 0, 0);
    draw();
  }).observe(wrap);
  // Colour a country. note is added to its pointer label.
  return { paint(id, color, note) { const c = shapes.find((s) => s.id === id); if (c) { Object.assign(c, { color, note }); wake(); } } };
}
