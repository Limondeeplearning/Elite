// Finds a jump by looking for free fall. While both feet are off the floor nothing but gravity acts on the
// body, so the centre of mass must follow a parabola whose curvature is g. Walking, crouching, arm swings and
// tracking slips do not, which is what keeps them from being read as a jump. The feet then fix the exact
// moments of take-off and landing around that stretch.
export const G = 9.81;
const med = a => { const s = a.filter(Number.isFinite).sort((p, q) => p - q), n = s.length; return n ? (s[n >> 1] + s[(n - 1) >> 1]) / 2 : NaN; };
const quant = (a, q) => { const s = a.filter(Number.isFinite).sort((p, r) => p - r); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Shoulder to hip to knee to ankle, as a share of standing height.
const CHAIN = .75, STATURE = 1.75;
export function bodyPoints(lm) {
  const sh = mid(lm[11], lm[12]), hip = mid(lm[23], lm[24]), kn = mid(lm[25], lm[26]), an = mid(lm[27], lm[28]), el = mid(lm[13], lm[14]), wr = mid(lm[15], lm[16]);
  const foot = mid(mid(lm[29], lm[30]), mid(lm[31], lm[32])), head = lm[0];
  const mix = k => .08 * head[k] + .497 * (.5 * sh[k] + .5 * hip[k]) + .056 * (sh[k] + el[k]) / 2 + .044 * (el[k] + wr[k]) / 2 + .2 * (.567 * hip[k] + .433 * kn[k]) + .093 * (.567 * kn[k] + .433 * an[k]) + .03 * foot[k];
  const legs = [[23, 25, 27], [24, 26, 28]].map(([a, b, c]) => len(lm[a], lm[b]) + len(lm[b], lm[c]));
  return { cy: mix('y'), cx: mix('x'), hy: hip.y, chain: len(sh, hip) + (legs[0] + legs[1]) / 2, low: Math.max(lm[29].y, lm[30].y, lm[31].y, lm[32].y) };
}

// Least-squares y = a t^2 + b t + c over points i..j, from running sums.
function sums(t, y) {
  const n = t.length, S = Array.from({ length: 8 }, () => new Float64Array(n + 1));
  for (let i = 0; i < n; i++) { const p = t[i], v = [1, p, p * p, p ** 3, p ** 4, y[i], p * y[i], p * p * y[i]]; v.forEach((x, k) => S[k][i + 1] = S[k][i] + x); }
  return S;
}
export function quad(t, y) {
  const m = t.reduce((a, b) => a + b, 0) / t.length, q = solve(sums(t.map(x => x - m), y), 0, t.length - 1);
  if (!q) return null; const vertex = m - q.b / (2 * q.a), at = x => q.a * (x - m) ** 2 + q.b * (x - m) + q.c;
  return { a: q.a, vertex, at, rms: Math.sqrt(t.reduce((s, x, i) => s + (y[i] - at(x)) ** 2, 0) / t.length) };
}
function solve(S, i, j) {
  const [n, s1, s2, s3, s4, y0, y1, y2] = S.map(k => k[j + 1] - k[i]);
  const D = s4 * (s2 * n - s1 * s1) - s3 * (s3 * n - s1 * s2) + s2 * (s3 * s1 - s2 * s2); if (Math.abs(D) < 1e-12) return null;
  const a = (y2 * (s2 * n - s1 * s1) - s3 * (y1 * n - s1 * y0) + s2 * (y1 * s1 - s2 * y0)) / D;
  const b = (s4 * (y1 * n - y0 * s1) - y2 * (s3 * n - s1 * s2) + s2 * (s3 * y0 - y1 * s2)) / D;
  const c = (s4 * (s2 * y0 - s1 * y1) - s3 * (s3 * y0 - s2 * y1) + y2 * (s3 * s1 - s2 * s2)) / D;
  return { a, b, c };
}

/* frames: [{t, lm}] in clip seconds, one per looked-at frame. slow: how many times slower than life the clip
   plays, or 0 to work it out from gravity. Returns null when nothing in the clip falls the way a body does. */
export function findJump(frames, { slow = 0, stature = STATURE } = {}) {
  const f = frames.filter(p => p.lm).map(p => ({ t: p.t, ...bodyPoints(p.lm) })).sort((a, b) => a.t - b.t);
  if (f.length < 6) return null;
  let best = null;
  for (const s of slow ? [slow] : [1, 2, 4, 8, 16]) {
    const c = search(f, s, stature, !slow); if (c && (!best || c.score > best.score)) best = c;
  }
  return best && edges(f, best);
}

function search(f, s, stature, guess) {
  const t = f.map(p => p.t / s), n = f.length, t0 = t[0], y = f.map(p => p.cy), S = sums(t.map(x => x - t0), y);
  const YY = new Float64Array(n + 1); y.forEach((v, i) => YY[i + 1] = YY[i] + v * v);
  let best = null;
  for (let i = 0; i < n; i++) for (let j = i + 4; j < n; j++) {
    const T = t[j] - t[i]; if (T < .16) continue; if (T > 1.02) break;
    if ((j - i) < T * 9) continue;                                     // too many frames missing
    const q = solve(S, i, j); if (!q || q.a <= 0) continue;            // y grows downward, so falling opens upward
    const v = t0 - q.b / (2 * q.a), where = (v - t[i]) / T; if (where < .2 || where > .8) continue;
    const m = i + Math.round((j - i) / 2), chain = quant(f.slice(Math.max(0, i - 3), j + 4).map(p => p.chain), .8), px = chain / (CHAIN * stature);
    const g = 2 * q.a / px; if (guess ? g < 6.6 || g > 14 : g < 5 || g > 17) continue;
    const k = [0, 1, 2, 3, 4, 5, 6, 7].map(z => S[z][j + 1] - S[z][i]);
    const sse = Math.max(0, YY[j + 1] - YY[i] - q.a * k[7] - q.b * k[6] - q.c * k[5]), rms = Math.sqrt(sse / (j - i + 1)) / chain;
    if (rms > .016) continue;
    // The feet must really be up in the middle, compared with just before and just after.
    const lift = Math.min(quant(f.slice(Math.max(0, i - 4), i + 1).map(p => p.low), .5), quant(f.slice(j, j + 5).map(p => p.low), .5)) - med(f.slice(Math.max(i, m - 1), m + 2).map(p => p.low));
    if (lift < .05 * chain) continue;
    const rise = G * T * T / 8 * px; if (lift < .3 * rise) continue;   // a flight that long would lift the feet further
    const score = T * (1 - rms / .03) * (1 - .5 * Math.abs(Math.log(g / G)));
    if (!best || score > best.score) best = { i, j, s, score, g, chain, px, rms, vertex: v };
  }
  return best;
}

function edges(f, c) {
  const { s, chain } = c, t = f.map(p => p.t / s), low = f.map(p => p.low);
  const apex = t.reduce((b, x, k) => Math.abs(x - c.vertex) < Math.abs(t[b] - c.vertex) ? k : b, 0);
  const win = (a, b) => low.filter((_, k) => t[k] >= a && t[k] <= b);
  // Curvature measured in this very clip turns pixels into metres.
  const q = quad(t.slice(c.i, c.j + 1), f.slice(c.i, c.j + 1).map(p => p.cy)), px = q && q.a > 0 ? Math.min(1.35 * c.px, Math.max(.75 * c.px, 2 * q.a / G)) : c.px;
  const side = dir => {                                               // -1 take-off, 1 landing
    const e = dir < 0 ? t[c.i] : t[c.j];
    const near = dir < 0 ? win(e - .3, e + .02) : win(e - .02, e + .3), floor = quant(near, .6);
    if (!isFinite(floor)) return null;
    const lift = Math.max(.022 * chain, 2.5 * med(near.map(v => Math.abs(v - floor))));
    // Walk outwards from the top of the jump to the first frame with a foot back on the floor.
    let k = apex; while (k + dir >= 0 && k + dir < f.length && floor - low[k] > lift) k += dir;
    if (floor - low[k] > lift) return null;                            // the clip starts or ends in the air
    // Once clear of the floor the feet travel with the body, so run the first clear frame back down at the
    // body's own speed. The answer has to fall between the last frame on the floor and the first one off it.
    const a = k - dir, h = floor - low[a], gap = Math.abs(c.vertex - t[a]), root = gap * gap + 2 * h / (G * px);
    const back = Math.sqrt(root) - gap;
    return { t: dir < 0 ? Math.max(t[k], t[a] - back) : Math.min(t[k], t[a] + back), floor };
  };
  const A = side(-1), B = side(1); if (!A || !B) return { partial: true, slow: s };
  const T = B.t - A.t; if (T < .12 || T > 1.05) return null;
  const flight = G * T * T / 8, up = c.vertex - A.t, rise = G * up * up / 2, travel = (q ? q.at(A.t) - q.at(c.vertex) : NaN) / px;
  return { takeoff: A.t * s, landing: B.t * s, slow: s, time: T, height: flight, rise, travel, gravity: c.g, scale: px, rms: c.rms, apex: c.vertex * s,
    // Two independent readings of the same flight should agree.
    sure: Math.abs(Math.sqrt(rise / flight) - 1) < .17 && c.rms < .013 };
}
