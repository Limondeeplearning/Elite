// Pure measurement maths. Times are real seconds, positions are video pixels (y grows downward).
export const G = 9.81;
export const flightHeight = t => G * t * t / 8;
// One frame of doubt in the flight time, expressed as height.
export const flightHeightError = (t, dt) => G * t * dt / 4;

// samples: {t, x}. Returns when the torso crosses each gate, whichever way the person runs.
export function crossings(samples, x1, x2) {
  const s = samples.filter(p => isFinite(p.x));
  if (s.length < 3) return null;
  const dir = Math.sign(s.at(-1).x - s[0].x) || 1;
  const [from, to] = dir > 0 ? [Math.min(x1, x2), Math.max(x1, x2)] : [Math.max(x1, x2), Math.min(x1, x2)];
  const hit = (i, g) => s[i].t + (g - s[i].x) / (s[i + 1].x - s[i].x) * (s[i + 1].t - s[i].t);
  const passes = (i, g) => (s[i].x - g) * dir < 0 && (s[i + 1].x - g) * dir >= 0;
  let end = -1;
  for (let i = 0; i < s.length - 1; i++) if (passes(i, to)) { end = i; break; }
  if (end < 0) return null;
  // Last time over the start line, so swaying on the line before setting off does not count.
  for (let i = end; i >= 0; i--) if (passes(i, from)) return { start: hit(i, from), finish: hit(end, to), dir };
  return null;
}

// Local straight-line fits give speed without amplifying jitter. pxPerM is the scale between the gates.
export function speedCurve(samples, pxPerM, half = .17) {
  const s = samples.filter(p => isFinite(p.x)), out = [];
  for (const c of s) {
    const w = s.filter(p => Math.abs(p.t - c.t) <= half);
    if (w.length < 4 || w[0].t > c.t - half * .6 || w.at(-1).t < c.t + half * .6) continue;
    const mt = w.reduce((a, p) => a + p.t, 0) / w.length, mx = w.reduce((a, p) => a + p.x, 0) / w.length;
    const v = w.reduce((a, p) => a + (p.t - mt) * (p.x - mx), 0) / w.reduce((a, p) => a + (p.t - mt) ** 2, 0);
    out.push({ t: c.t, v: Math.abs(v) / pxPerM });
  }
  return out;
}

// Distance between two marks, measured along the scale line that lies on the floor.
export function alongScale(p, q, s1, s2, metres) {
  const dx = s2.x - s1.x, dy = s2.y - s1.y, L = Math.hypot(dx, dy);
  return L ? Math.abs((q.x - p.x) * dx + (q.y - p.y) * dy) / L / L * metres : NaN;
}

// ---------- timed distances
export const YD = .9144;
export const MARKS = [[10, '10 m'], [20, '20 m'], [30, '30 m'], [40 * YD, '40 yd'], [60, '60 m'], [100, '100 m']];

// samples: {t, x}. Times a run of `metres` between two gates, in either direction.
// firstMove: from a standstill the clock starts at the first movement, as in a hand-timed 40, because a
// body leaning behind the line would otherwise get a free start of a few tenths.
export function timeRun(samples, x1, x2, metres, firstMove = true) {
  const s = samples.filter(p => isFinite(p.x)); if (s.length < 8 || !(metres > 0) || x1 === x2) return null;
  const ppm = Math.abs(x2 - x1) / metres, dir = Math.sign(s.at(-1).x - s[0].x) || 1, line = dir > 0 ? Math.min(x1, x2) : Math.max(x1, x2);
  // Metres past the start line: a 3-point median drops single tracking slips, a short average calms jitter.
  const raw = s.map((p, i) => { const w = s.slice(Math.max(0, i - 1), i + 2).map(q => q.x).sort((a, b) => a - b); return { t: p.t, d: (w[w.length >> 1] - line) * dir / ppm }; });
  const d = raw.map((p, i) => { let a = i, b = i; while (a > 0 && b < raw.length - 1 && raw[b + 1].t - p.t < .07 && p.t - raw[a - 1].t < .07) { a--; b++; } const w = raw.slice(a, b + 1); return { t: p.t, d: w.reduce((n, q) => n + q.d, 0) / w.length }; });
  const cross = (m, from = 0) => { for (let i = Math.max(1, from); i < d.length; i++) if (d[i - 1].d < m && d[i].d >= m) return { t: d[i - 1].t + (m - d[i - 1].d) / (d[i].d - d[i - 1].d) * (d[i].t - d[i - 1].t), i }; return null; };
  let end = cross(metres); if (!end) return null;
  let gate = null; for (let i = end.i; i > 0; i--) if (d[i - 1].d < 0 && d[i].d >= 0) { gate = cross(0, i); break; }
  // Standing start: still for a moment close to the line just before the run.
  let start = gate?.t, standing = false, rest = null;
  const upto = gate ? gate.i : d.findIndex(p => p.d > 1.5);
  for (let i = upto; i >= 0; i--) {
    const w = d.filter(p => p.t <= d[i].t && p.t > d[i].t - .3); if (w.length < 4 || d[i].t - d[0].t < .25) break;
    const lo = Math.min(...w.map(p => p.d)), hi = Math.max(...w.map(p => p.d));
    if (hi - lo < .16 && hi > -2.5 && hi < 1) { rest = w.map(p => p.d).sort((a, b) => a - b)[w.length >> 1]; standing = true;
      // The tail of that quiet spell may already hold the first lean, so rest comes from its earlier half.
      const q = d.filter(p => p.t <= d[i].t - .15 && p.t > d[i].t - .55).map(p => p.d).sort((a, b) => a - b); if (q.length > 2) rest = q[q.length >> 1];
      const j = Math.max(1, d.findIndex(p => p.t > d[i].t - .3)), a = cross(rest + .15, j), b = cross(rest + .6, j);
      // Distance grows with the square of time off the mark, so 0.15 m and 0.6 m point back to the moment of moving.
      if (a && b && firstMove) start = a.t - Math.min(.45, b.t - a.t); break; }
  }
  if (start == null || !(end.t > start)) return null;
  const run = { start, finish: end.t, standing, time: end.t - start, dir, splits: [], est: [] };
  for (const [m, name] of MARKS) if (m < metres - .3) { const c = cross(m); if (c && c.t > start) run.splits.push({ m, name, t: c.t - start }); }
  if (standing && firstMove) run.est = project(d.filter(p => p.t >= start && p.t <= end.t + .2), start, rest, metres);
  return run;
}

// Speed builds towards a personal ceiling: x = V (t - k (1 - e^(-t/k))). Fitted to the filmed part, it can be
// carried a little further. It knows nothing about tiring, so it is only used up to about three times as far.
function project(d, t0, rest, metres) {
  if (metres < 19.5 || d.length < 20) return [];
  const f = (t, k) => t <= 0 ? 0 : t - k * (1 - Math.exp(-t / k)); let b = null;
  for (let k = .5; k <= 2.2; k += .02) for (let o = -.1; o <= .101; o += .02) {
    let a = 0, c = 0, y = 0; for (const p of d) { const g = f(p.t - t0 - o, k), x = p.d - rest; a += g * g; c += g * x; y += x * x; }
    const e = y - c * c / a; if (!b || e < b.e) b = { e, k, o, V: c / a };
  }
  if (Math.sqrt(b.e / d.length) > .3 || b.V > 13 || 1 - Math.exp(-(d.at(-1).t - t0) / b.k) < .8) return [];
  const at = m => { let lo = 0, hi = 60; for (let i = 0; i < 50; i++) { const q = (lo + hi) / 2; b.V * f(q, b.k) < m - rest ? lo = q : hi = q; } return lo + b.o; };
  return MARKS.filter(([m]) => m > metres + .3 && m <= metres * (metres < 29.5 ? 1.9 : 3.4)).map(([m, name]) => ({ m, name, t: at(m) }));
}
