import { timeRun, YD, MARKS, speedCurve, flightHeight, flightHeightError, alongScale } from './measure.js';
import { findJump } from './jump.js';
import { loadPose, findPerson } from './pose.js';
import { scenes } from './scenes.js';

const $ = id => document.getElementById(id), v = $('v'), over = $('over');
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('sj.' + k)) ?? d; } catch { return d; } }, set(k, x) { try { localStorage.setItem('sj.' + k, JSON.stringify(x)); } catch {} } };
const TESTS = {
  sprint: { name: 'Sprint', a: 'Start', b: 'Finish', dist: 20, lab: 'Sprint distance', follow: [
    'Mark a clear start line and a clear finish line, a measured distance apart.',
    'Stand near the finish. Keep filming in one take from before the first movement until the runner is past the line.',
    'You may turn the phone to follow the runner. Do not cut or trim the clip in between.',
    'Step to the first movement and press Set here for the start, then to the chest reaching the line and press Set here for the finish.'], how: [
    'Put one cone at the start and one at the finish, in the lane the athlete runs in.',
    'Stand to the side, level with the middle, far enough back that both cones fit in view.',
    'Keep the phone still and upright on a tripod or bench, with no one else in the shot.',
    'Have the athlete stand still at the start for a second, then drag the two gate lines onto the cones.'] },
  vertical: { name: 'Vertical jump', a: 'Take-off', b: 'Landing', how: [
    'Set the phone low and still, 2 to 4 m away, with feet and head in view and no one else in the shot.',
    'Film at the highest frame rate you can. 120 or 240 frames per second is best.',
    'Take off and land on the same spot, with legs straight on landing. Tucking the knees inflates the height.',
    'Check that take-off is the first frame with both feet off the floor, and landing the first frame touching it.'] },
  broad: { name: 'Broad jump', a: 'Take-off', b: 'Landing', dist: 2, lab: 'Length of the tape or scale line', how: [
    'Lay a tape or two marks of known distance along the jump, right beside where the athlete lands.',
    'Film square-on from the side, 4 to 6 m away, with the whole jump in view.',
    'Keep the phone still, with no one else in the shot. An angled view stretches one end.',
    'Drag the green line onto the tape, then check the toe mark at take-off and the heel mark at landing.'] }
};
const S = { test: store.get('test', 'vertical'), units: store.get('units', 'm'), dist: store.get('dist', { sprint: 20, broad: 2 }), film: store.get('film', 'still'), clock: store.get('clock', 'move'), clip: null, dt: 1 / 30, slow: 1, slowSet: 0, jump: null, samples: [], marks: {}, manual: {}, geo: {}, set: {}, busy: 0, rows: [] };
if (!TESTS[S.test]) S.test = 'vertical';
const FT = .3048, imp = () => S.units === 'i';
const say = (t, bad) => { $('status').textContent = t; $('status').classList.toggle('bad', !!bad); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---------- formatting
function fmt(test, val) {
  if (test === 'sprint') return imp() ? [(val * 2.23694).toFixed(1), 'mph'] : [(val * 3.6).toFixed(1), 'km/h'];
  if (!imp()) return test === 'broad' ? [val.toFixed(2), 'm'] : [(val * 100).toFixed(1), 'cm'];
  const inch = val / .0254;
  if (test === 'vertical') return [inch.toFixed(1), 'in'];
  const r = Math.round(inch * 2) / 2; return [`${Math.floor(r / 12)}′ ${(r % 12).toFixed(1)}″`, ''];
}
const follow = () => S.test === 'sprint' && S.film === 'follow';
// 36.576 m is 40 yards whichever units are showing.
const distName = m => MARKS.find(([x]) => Math.abs(x - m) < .02)?.[1] ?? (imp() ? +(m / YD).toFixed(1) + ' yd' : +(+m).toFixed(2) + ' m');
const small = m => imp() ? (m / .0254).toFixed(1) + ' in' : (m * 100).toFixed(1) + ' cm';

// ---------- frame-exact seeking
const hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
let seekQ = Promise.resolve();
function seek(t) {
  return seekQ = seekQ.catch(() => {}).then(() => new Promise(res => {
    if (!S.clip) return res(0);
    t = clamp(t, 0, Math.max(0, S.clip.dur - 1e-4));
    let media = null, done = false, cb, timer;
    const end = () => { if (done) return; done = true; clearTimeout(timer); v.removeEventListener('seeked', onSeek); if (cb && media == null) v.cancelVideoFrameCallback(cb); S.now = media ?? v.currentTime; res(S.now); };
    const onSeek = () => { if (!hasRvfc || media != null) end(); else { clearTimeout(timer); timer = setTimeout(end, 60); } };
    if (hasRvfc) cb = v.requestVideoFrameCallback((_, m) => { media = m.mediaTime; if (!v.seeking) end(); });
    v.addEventListener('seeked', onSeek); timer = setTimeout(end, 4000);
    v.currentTime = t;
  }));
}
const show = async t => { v.pause(); await seek(t); paint(); };
const frameAt = t => t + S.dt * .5;            // aim for the middle of a frame, never its edge

async function detectDt() {
  if (!hasRvfc) return null;
  const t0 = S.clip.dur * .4, edges = []; let m = await seek(t0), t = t0;
  for (let i = 0; i < 90 && edges.length < 3; i++) { t += .004; const n = await seek(t); if (n > m + 1e-5) { edges.push(n); m = n; } }
  if (edges.length < 3) return null;
  const d = (edges[2] - edges[0]) / 2;
  return d > .0033 && d < .11 ? d : null;       // below that the browser is echoing our own steps
}

// ---------- loading a clip
let token = 0;
async function openClip(blob, recorded) {
  closeCam(); const my = ++token; S.busy++;
  try {
    if (S.clip) URL.revokeObjectURL(S.clip.url);
    const url = URL.createObjectURL(blob);
    S.clip = null; S.samples = []; S.marks = {}; S.manual = {}; S.set = {}; S.geo = {}; S.saved = false; S.scanned = false; S.jump = S.run = null; S.trim = null;
    say('Opening the clip…'); $('scene').style.display = 'none'; v.hidden = false; over.hidden = true;
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('format')); setTimeout(() => no(new Error('slow')), 30000); v.srcObject = null; v.src = url; v.load(); });
    if (!isFinite(v.duration)) { v.currentTime = 1e7; await new Promise(r => { v.ondurationchange = () => isFinite(v.duration) && r(); setTimeout(r, 3000); }); v.ondurationchange = null; }
    if (my !== token) return;
    const dur = isFinite(v.duration) ? v.duration : v.currentTime;
    S.clip = { url, dur, W: v.videoWidth, H: v.videoHeight };
    if (!S.clip.W) throw new Error('format');
    const st = $('stage').style; st.aspectRatio = `${S.clip.W}/${S.clip.H}`; st.width = `min(100%, calc(72vh * ${S.clip.W / S.clip.H}))`;
    over.setAttribute('viewBox', `0 0 ${S.clip.W} ${S.clip.H}`); defaults();
    const found = await detectDt(); S.autoDt = found; S.dt = +$('fps').value ? 1 / $('fps').value : found ?? 1 / 30;
    await seek(0); S.trimBy = false; fitTrim(); await film(my); await seek(S.trim.a); layout();
  } catch (e) {
    S.clip = null; layout(); say(e.message === 'format' ? 'This browser cannot play that video. Try an MP4 (H.264) clip.' : 'That clip took too long to open. Try a shorter one.', true); return;
  } finally { S.busy--; layout(); }
  if (my !== token) return;
  // A clip just recorded here is already the right length, so it is scanned at once. Others are trimmed first.
  if (recorded && S.clip.dur <= limit() + .5) await analyse();
  else say(S.clip.dur > limit() + .05 ? `This clip is ${secs(S.clip.dur)} long. ${follow() ? 'Pick' : 'Only'} ${follow() ? 'the part with the run' : `${secs(limit())} can be scanned at once`}, so slide the green box over the ${S.test === 'sprint' ? 'run' : 'jump'}.` : 'Trim away what you do not need, or go ahead with the whole clip.');
}
function defaults() {
  const { W, H } = S.clip;
  S.geo = { g1: { x: W * .2, y: H / 2 }, g2: { x: W * .8, y: H / 2 }, s1: { x: W * .25, y: H * .88 }, s2: { x: W * .75, y: H * .88 }, toe: { x: W * .35, y: H * .8 }, heel: { x: W * .65, y: H * .8 } };
}

// ---------- choosing the part to scan
// Longest part, in real seconds, by sprint distance. Distances in between are read off the same line.
const CAPS = [[10, 8], [20, 10], [30, 12], [40 * YD, 14], [60, 20], [100, 30]], JUMP_CAP = 10;
function cap() {
  if (S.test !== 'sprint') return JUMP_CAP;
  const d = S.dist.sprint; if (!(d > 10)) return CAPS[0][1];
  for (let i = 1; i < CAPS.length; i++) if (d <= CAPS[i][0] + .01) { const [a, p] = CAPS[i - 1], [b, q] = CAPS[i]; return Math.round(p + (q - p) * Math.min(1, (d - a) / (b - a))); }
  return Math.min(90, Math.round(30 * d / 100));
}
const limit = () => cap() * (S.slowSet || 1);      // slowed clips play for longer than the real thing
const secs = s => (s < 9.95 && Math.abs(s - Math.round(s)) > .05 ? s.toFixed(1) : Math.round(s)) + ' s';
function fitTrim(hold = 'a') {
  if (!S.clip) return; const max = Math.min(limit(), S.clip.dur), min = Math.min(.5, S.clip.dur);
  if (!S.trim || !S.trimBy) { S.trim = { a: 0, b: max }; return; }
  let { a, b } = S.trim; a = clamp(a, 0, S.clip.dur - min); b = clamp(b, min, S.clip.dur);
  if (b - a < min) hold === 'a' ? b = a + min : a = b - min;
  if (b - a > max) hold === 'a' ? b = a + max : a = b - max;
  S.trim = { a, b };
}
async function film(my) {                             // a strip of small pictures to aim by
  const c = $('frames'), n = 8, x = c.getContext('2d'); c.width = 960; c.height = 108; x.fillStyle = '#363836'; x.fillRect(0, 0, c.width, c.height);
  const { W, H, dur } = S.clip, w = c.width / n, k = Math.max(w / W, c.height / H);
  for (let i = 0; i < n; i++) { await seek(dur * (i + .5) / n); if (my !== token || !S.clip) return; x.drawImage(v, (W - w / k) / 2, (H - c.height / k) / 2, w / k, c.height / k, i * w, 0, w, c.height); }
}
function drawTrim() {
  if (!S.clip || !S.trim) return; const { a, b } = S.trim, D = S.clip.dur, real = x => (x / (S.slowSet || 1));
  $('sel').style.left = a / D * 100 + '%'; $('sel').style.width = (b - a) / D * 100 + '%';
  for (const [id, x] of [['ta', a], ['tb', b]]) { const e = $(id); e.style.left = x / D * 100 + '%'; e.setAttribute('aria-valuemax', D.toFixed(1)); e.setAttribute('aria-valuenow', x.toFixed(1)); e.setAttribute('aria-valuetext', x.toFixed(1) + ' seconds'); }
  $('trimtxt').textContent = `${a.toFixed(1)} s to ${b.toFixed(1)} s of ${D.toFixed(1)} s. Selected ${(b - a).toFixed(1)} s, limit ${secs(limit())}${S.slowSet > 1 ? ` (${secs(cap())} of real time)` : ''}.`;
}
let want = null, peeking = false;
async function peek(t) { want = t; if (peeking) return; peeking = true; while (want != null) { const t = want; want = null; await show(t); } peeking = false; }
function setTrim(a, b, hold) { S.trimBy = true; S.trim = { a, b }; fitTrim(hold); drawTrim(); }
let grab = null;
$('strip').addEventListener('pointerdown', e => {
  if (S.busy || !S.clip) return; const r = $('strip').getBoundingClientRect(), t = (e.clientX - r.left) / r.width * S.clip.dur, near = 26 / r.width * S.clip.dur, { a, b } = S.trim;
  const da = Math.abs(t - a), db = Math.abs(t - b); let k = da <= near || db <= near ? (da < db || (da === db && t < a) ? 'a' : 'b') : t > a && t < b ? 'm' : null;
  if (!k) { const w = b - a; a0(clamp(t - w / 2, 0, S.clip.dur - w), w); k = 'm'; }
  // With the whole clip picked there is nothing to slide, so the nearer end is taken instead.
  if (k === 'm' && S.trim.b - S.trim.a > S.clip.dur - .05) k = da < db ? 'a' : 'b';
  grab = { k, t, a: S.trim.a, b: S.trim.b, id: e.pointerId }; $('strip').setPointerCapture(e.pointerId); e.preventDefault();
});
function a0(a, w) { setTrim(a, a + w, 'a'); peek(a); }
$('strip').addEventListener('pointermove', e => {
  if (!grab || e.pointerId !== grab.id) return; const r = $('strip').getBoundingClientRect(), d = (e.clientX - r.left) / r.width * S.clip.dur - grab.t, w = grab.b - grab.a;
  if (grab.k === 'm') a0(clamp(grab.a + d, 0, S.clip.dur - w), w);
  else if (grab.k === 'a') { setTrim(Math.min(grab.a + d, grab.b - .5), grab.b, 'a'); peek(S.trim.a); }
  else { setTrim(grab.a, Math.max(grab.b + d, grab.a + .5), 'b'); peek(S.trim.b); }
});
for (const n of ['pointerup', 'pointercancel']) $('strip').addEventListener(n, () => { grab = null; });
for (const [id, k] of [['ta', 'a'], ['tb', 'b']]) $(id).addEventListener('keydown', e => {
  const d = { ArrowLeft: -.1, ArrowDown: -.1, ArrowRight: .1, ArrowUp: .1, PageDown: -1, PageUp: 1 }[e.key]; if (!d || S.busy || !S.clip) return; e.preventDefault();
  const t = { ...S.trim }; t[k] += d; if (t.b - t.a < .5) return; setTrim(t.a, t.b, k); peek(S.trim[k]);
});
$('fromhere').onclick = () => { const t = S.now ?? 0; setTrim(t, Math.max(S.trim.b, t + .5), 'a'); };
$('tohere').onclick = () => { const t = S.now ?? 0; setTrim(Math.min(S.trim.a, t - .5), t, 'b'); };
// Limits move with the distance, the test and the clip speed.
const replan = () => { if (S.clip) { fitTrim(); drawTrim(); } };

// ---------- finding the athlete
const progress = p => { $('bar').hidden = p == null; if (p != null) $('bar').firstElementChild.style.width = (p * 100).toFixed(1) + '%'; };
const tidy = m => [...m.values()].filter(Boolean).sort((a, b) => a.vt - b.vt).map(p => ({ ...p, t: p.vt / S.slow }));
async function analyse() {
  const my = ++token, stop = () => my !== token; S.busy++; layout();
  try {
    fitTrim(); S.scanned = true; if (follow()) { S.samples = []; S.slow = S.slowSet || 1; S.run = null; S.marks = {}; S.manual = {}; report(); await seek(S.trim.a); return; }
    say('Loading the body tracker (about 22 MB the first time)…'); progress(0);
    const model = await loadPose(progress); if (stop()) return;
    S.slow = S.slowSet || 1; S.jump = null; S.marks = {}; S.manual = {};
    const { a: from0, b: dur } = S.trim, span = dur - from0, seen = new Map(); let last = null, lastT = 0;
    const scan = async (list, from, to) => {
      for (let i = 0; i < list.length; i++) {
        // Already looked at this frame: no need to visit it again.
        if ([...seen.keys()].some(k => list[i] * 1e5 >= k - 1 && list[i] * 1e5 < k + S.dt * .98e5)) continue;
        const t = await seek(list[i]); if (stop()) return;
        const key = Math.round(t * 1e5);
        if (last && Math.abs(t - lastT) > .6 * S.slow) last = null;
        if (!seen.has(key)) {
          const d = findPerson(model, v, S.clip.W, S.clip.H, last, !last && i % 5 === 0);
          seen.set(key, d && { ...d, vt: t, t: t / S.slow });
        }
        const d = seen.get(key); if (d) { last = d; lastT = t; }
        if (i % 3 === 0) { progress(from + (to - from) * i / list.length); S.samples = tidy(seen); paint(); await wait(0); }
      }
      S.samples = tidy(seen);
    };
    const every = (a, b, step) => { const o = []; for (let t = Math.max(from0, a); t < Math.min(dur, b); t += step) o.push(frameAt(t)); return o; };
    const jump = () => findJump(S.samples.map(p => ({ t: p.vt, lm: p.lm })), { slow: S.slowSet });
    say('Following the athlete…');
    if (S.test === 'sprint') await scan(every(from0, dur, Math.max(S.dt, S.slow / 30)), 0, 1);
    else {
      // A light pass finds the free fall, then every useful frame around it is read.
      await scan(every(from0, dur, Math.max(S.dt, span / 240, 1 / 15)), 0, .5); if (stop()) return;
      let j = jump();
      if (!j || j.partial) { say('Looking closer…'); await scan(every(from0, dur, Math.max(S.dt, span / 600, 1 / 30)), .5, .75); if (stop()) return; j = jump(); }
      if (j && !j.partial) {
        S.slow = j.slow; const k = j.slow, near = [...every(j.takeoff - .25 * k, j.landing + .25 * k, Math.max(S.dt, k / 30)), ...every(j.takeoff - .07 * k, j.takeoff + .07 * k, S.dt), ...every(j.landing - .07 * k, j.landing + .07 * k, S.dt)];
        say('Pinning take-off and landing…'); await scan(near.sort((a, b) => a - b), .75, 1); if (stop()) return;
        j = jump() ?? j;
      }
      S.jump = j; if (j) S.slow = j.slow; S.samples = tidy(seen);
    }
    if (stop()) return;
    if (S.samples.length < 6) { say('No one could be followed in this clip. Step through it and set the two marks by hand.', true); return; }
    autoMarks(); report();
    await seek(frameAt(S.marks.a ?? S.samples[0].vt));
  } catch (e) { console.error(e); if (!stop()) say('The body tracker could not start in this browser. You can still step through the clip and set the marks by hand.', true); }
  finally {
    S.busy--; if (!stop()) progress(null); layout();
    // On a phone the number sits below the trim box, so bring it into view.
    if (!stop() && measure()?.value && $('result').getBoundingClientRect().top > innerHeight * .8) $('result').scrollIntoView({ block: 'center' });
  }
}
const nearest = vt => S.samples.reduce((b, s) => !b || Math.abs(s.vt - vt) < Math.abs(b.vt - vt) ? s : b, null);
function autoMarks() {
  const s = S.samples; if (!s.length) return;
  if (S.test === 'sprint') {
    const r = S.run = S.set.gates && !follow() ? timeRun(s, S.geo.g1.x, S.geo.g2.x, S.dist.sprint, S.clock === 'move') : null;
    if (!S.manual.a) S.marks.a = r ? r.start * S.slow : undefined; if (!S.manual.b) S.marks.b = r ? r.finish * S.slow : undefined; return;
  }
  const f = S.jump; if (!f || f.partial) return;
  if (!S.manual.a) S.marks.a = f.takeoff; if (!S.manual.b) S.marks.b = f.landing;
  if (S.test === 'broad') footMarks();
}
// Front-most toe as the feet leave, rear-most heel as they land.
const tip = (p, ids, right) => ids.map(i => p.lm[i]).reduce((a, b) => (b.x > a.x) === right ? b : a);
function footMarks() {
  const p = S.marks.a != null && nearest(S.marks.a), q = S.marks.b != null && nearest(S.marks.b); if (!p || !q) return;
  const right = q.x > p.x;
  if (!S.set.toe) S.geo.toe = tip(p, [31, 32], right);
  if (!S.set.heel) S.geo.heel = tip(q, [29, 30], !right);
}
function report(extra = '') {
  if (follow()) say('Step to the first movement and press Set here for the start. Then do the same for the finish.' + extra);
  else if (S.test === 'sprint') say((S.set.gates ? S.marks.a != null && S.marks.b != null ? (S.run?.standing && S.clock === 'move' ? 'Run timed from the first movement.' : 'Run timed from the start gate.') : 'The athlete was not seen crossing both gates in the scanned part. Move the gates or set the marks by hand.' : 'Athlete found. Now drag the two gate lines onto your cones.') + extra, S.set.gates && S.marks.b == null);
  else if (S.jump?.partial) say('The scanned part starts or ends in mid-air. Pick a part that runs from standing still to standing still, or set the marks by hand.' + extra, true);
  else if (S.marks.a == null) say('No jump was found: nothing in the scanned part falls the way a body does. Pick another part, or set take-off and landing by hand.' + extra, true);
  else say((S.jump?.slow > 1 && !S.slowSet ? `Slow motion found: this clip plays ${S.jump.slow}× slower than life, and the result allows for it. ` : '') + (S.test === 'broad' && !S.set.scale ? 'Jump found. Drag the green line onto your tape for an exact distance.' : 'Jump found.') + extra);
}

// ---------- result
function measure() {
  const { a, b } = S.marks, T = (b - a) / S.slow, dt = S.dt / S.slow, d = S.dist[S.test];
  if (!(T > 0)) return null;
  const j = !S.manual.a && !S.manual.b && S.jump && !S.jump.partial ? S.jump : null;
  // Beyond anything a person has done, the marks or the clip speed are wrong, so no number is shown.
  const no = (what) => ({ hint: `That would be ${what}, which nobody can do. Check both marks, and the clip speed under “Clip plays at”.`, warn: true });
  if (S.test === 'vertical') {
    const h = flightHeight(T); if (T > 1.03) return no(fmt('vertical', h).join(' '));
    return { value: h, time: T, facts: [['Time in the air', T.toFixed(3) + ' s'], ['Take-off speed', imp() ? (9.81 * T / 2 / FT).toFixed(1) + ' ft/s' : (9.81 * T / 2).toFixed(2) + ' m/s'], ...(j ? [['Body path says', small(j.travel)]] : []), ['One frame is worth', small(flightHeightError(T, dt))]],
      note: j && !j.sure ? 'Low confidence: the feet and the body path disagree. Check both marks.' : 'Height from time in the air.', warn: j && !j.sure };
  }
  if (S.test === 'broad') {
    const g = S.geo; if (T > 1.03) return no('a ' + T.toFixed(2) + ' s flight');
    // Without a tape, the pull of gravity in the clip itself gives the scale.
    const px = S.set.scale ? d / Math.hypot(g.s2.x - g.s1.x, g.s2.y - g.s1.y) : S.jump?.scale ? 1 / S.jump.scale : 0;
    if (!(px > 0)) return { hint: 'Drag the green line onto your tape to get a distance.' };
    const m = S.set.scale ? alongScale(g.toe, g.heel, g.s1, g.s2, d) : Math.abs(g.heel.x - g.toe.x) * px;
    if (m > 3.9) return no(fmt('broad', m).join(' '));
    return { value: m, time: T, facts: [['Time in the air', T.toFixed(3) + ' s'], ['Scale from', S.set.scale ? 'your tape' : 'gravity']], note: S.set.scale ? 'Toe at take-off to heel at landing.' : 'Estimate. Drag the green line onto your tape for an exact distance.' };
  }
  if (!(d > 0)) return null;
  if (d / T > 12.6) return no(`${distName(d)} in ${T.toFixed(2)} s`);
  const hand = S.manual.a || S.manual.b, run = hand ? null : S.run, sp = fmt('sprint', d / T).join(' ');
  const out = { value: d / T, time: T, distance: d, facts: [['Average speed', sp]], run,
    note: hand ? 'Timed between the two marks you set.' : run?.standing && S.clock === 'move' ? 'Timed from the first movement to the finish.' : 'Timed from the start gate to the finish, moving start.' };
  const w = !follow() && S.set.gates && Math.abs(S.geo.g2.x - S.geo.g1.x);
  if (w && S.samples.length) {
    out.curve = speedCurve(S.samples, w / d).filter(p => p.t >= a / S.slow && p.t <= b / S.slow);
    if (out.curve.length > 3) { out.peak = Math.max(...out.curve.map(p => p.v)); const f = fmt('sprint', out.peak); out.facts.push(['Top speed', f.join(' ')]); } else out.curve = null;
  }
  return out;
}
function drawCurve(c) {
  const s = $('curve'); s.toggleAttribute('hidden', !c); if (!c) return;
  const W = s.clientWidth || 360, H = 150, t0 = c[0].t, t1 = c.at(-1).t, top = Math.max(...c.map(p => p.v)) * 1.22;
  const X = t => 4 + (W - 8) * (t - t0) / (t1 - t0 || 1), Y = q => H - 24 - (H - 34) * q / top, pk = c.reduce((a, b) => b.v > a.v ? b : a), x = X(pk.t);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  s.innerHTML = `<path d="M4 ${H - 24}H${W - 4}" stroke="var(--line)"/><path d="M${c.map(p => X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join('L')}" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round"/><circle cx="${x}" cy="${Y(pk.v)}" r="5" fill="var(--accent)"/><text x="${clamp(x, 50, W - 50)}" y="${Y(pk.v) - 10}" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ink)">${fmt('sprint', pk.v).join(' ')}</text><text x="4" y="${H - 6}" font-size="14" fill="var(--soft)">start</text><text x="${W - 4}" y="${H - 6}" text-anchor="end" font-size="14" fill="var(--soft)">finish</text>`;
}
function results() {
  const has = !!S.clip, r = has && measure(), t = TESTS[S.test], sprint = S.test === 'sprint'; $('result').hidden = $('marks').hidden = !has; $('savebox').hidden = !(r && r.value);
  if (!has) return;
  $('rname').textContent = sprint ? distName(S.dist.sprint) + ' sprint' : t.name; const big = $('big'); big.textContent = '';
  if (r && r.value) { const [n, u] = sprint ? [r.time.toFixed(2), 's'] : fmt(S.test, r.value); big.append(n); if (u) { const e = document.createElement('small'); e.textContent = u; big.append(e); } } else big.textContent = '–';
  $('rnote').textContent = r ? r.note ?? r.hint : S.busy ? 'Working on it…' : !S.scanned ? 'Pick the part to scan first.' : sprint && !follow() && !S.set.gates ? 'Drag the gate lines onto your cones.' : S.marks.b <= S.marks.a ? `${t.b} has to come after ${t.a.toLowerCase()}.` : 'Set both marks to get a result.';
  $('rnote').style.color = r?.warn ? 'var(--warn)' : '';
  $('facts').innerHTML = (r?.facts ?? []).map(([k, x]) => `<div><dt>${k}</dt><dd>${x}</dd></div>`).join('');
  const run = r?.run, rows = run ? [...run.splits.map(x => [x.name, x.t, '']), ...(run.splits.length || run.est.length ? [[distName(S.dist.sprint), r.time, 'finish']] : []), ...run.est.map(x => [x.name, x.t, 'estimate'])] : [];
  $('splits').innerHTML = rows.map(([n, x, k]) => `<tr class="${k}"><td>${n}</td><td>${k === 'estimate' ? 'estimate, not filmed' : k === 'finish' ? 'measured, full run' : 'measured split'}</td><td>${k === 'estimate' ? 'about ' + x.toFixed(1) : x.toFixed(2)} s</td></tr>`).join('');
  drawCurve(r?.curve);
  $('marks').innerHTML = ['a', 'b'].map(k => `<div class="mark"><div><b>${t[k]}</b><span>${S.marks[k] != null ? (S.marks[k] / S.slow).toFixed(3) + ' s' + (S.manual[k] ? ', set by hand' : ', found automatically') : 'not set'}</span></div><button class="btn" data-go="${k}" ${S.marks[k] == null ? 'disabled' : ''}>View</button><button class="btn" data-set="${k}">Set here</button></div>`).join('');
  $('save').textContent = S.saved ? 'Saved' : 'Save result'; $('save').disabled = !!S.saved || S.busy > 0;
}
$('marks').onclick = e => {
  const { go, set } = e.target.dataset; if (S.busy && go) return;
  if (go) show(frameAt(S.marks[go]));
  if (set) { token += S.busy ? 1 : 0; S.marks[set] = S.now ?? v.currentTime; S.manual[set] = true; S.saved = false; if (S.test === 'broad') footMarks(); say(`${TESTS[S.test][set]} set to this frame.`); progress(null); paint(); results(); }
};

// ---------- overlay
const BONES = [[11, 12], [23, 24], [11, 23], [12, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30], [11, 13], [13, 15], [12, 14], [14, 16]];
let drag = null;
// Once a part has been scanned the slider covers just that part.
const view = () => S.scanned && S.trim ? S.trim : { a: 0, b: S.clip.dur };
function paint() {
  if (!S.clip) return;
  const { W, H } = S.clip, k = W / (over.clientWidth || W), g = S.geo, t = S.now ?? 0, out = [], line = (a, b, c, w, x = '') => `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${c}" stroke-width="${w * k}" stroke-linecap="round" ${x}/>`;
  const knob = (id, p, c) => `<g class="h" data-h="${id}"><circle cx="${p.x}" cy="${p.y}" r="${24 * k}" fill="transparent"/><circle cx="${p.x}" cy="${p.y}" r="${9 * k}" fill="${c}" stroke="#08080a" stroke-width="${2 * k}"/></g>`;
  const word = (x, y, s) => `<text x="${clamp(x, 50 * k, W - 50 * k)}" y="${y}" font-size="${15 * k}" font-weight="600" font-family="Barlow,sans-serif" text-anchor="middle" fill="#fff" stroke="#08080a" stroke-width="${3 * k}" paint-order="stroke">${s}</text>`;
  const s = nearest(t);
  if (s && Math.abs(s.vt - t) < Math.max(S.dt, S.slow / 30) * 1.1) out.push(BONES.map(([a, b]) => line(s.lm[a], s.lm[b], '#fff', 2.5, 'opacity=".85"')).join(''));
  if (S.test === 'sprint' && !follow()) {
    if (S.samples.length > 1) out.push(`<polyline points="${S.samples.map(p => p.x.toFixed(0) + ',' + p.y.toFixed(0)).join(' ')}" fill="none" stroke="#ffffff" stroke-width="${2 * k}"/>`);
    for (const [id, n] of S.run?.dir < 0 ? [['g1', 'finish'], ['g2', 'start']] : [['g1', 'start'], ['g2', 'finish']]) out.push(line({ x: g[id].x, y: 0 }, { x: g[id].x, y: H }, '#3ddc6f', 2.5), knob(id, g[id], '#3ddc6f'), word(g[id].x, 20 * k, n));
  }
  if (S.test === 'broad') out.push(line(g.s1, g.s2, '#3ddc6f', 3), knob('s1', g.s1, '#3ddc6f'), knob('s2', g.s2, '#3ddc6f'), word((g.s1.x + g.s2.x) / 2, Math.max(g.s1.y, g.s2.y) + 22 * k > H ? g.s1.y - 12 * k : (g.s1.y + g.s2.y) / 2 + 22 * k, 'your tape'),
    ...(S.marks.a != null ? [knob('toe', g.toe, '#ffffff'), word(g.toe.x, g.toe.y - 16 * k, 'toe'), knob('heel', g.heel, '#ffffff'), word(g.heel.x, g.heel.y - 16 * k, 'heel')] : []));
  over.innerHTML = out.join('');
  const vw = view(); if (!drag) $('seek').value = (t - vw.a) / (vw.b - vw.a); $('head').style.left = t / S.clip.dur * 100 + '%'; $('tc').textContent = (t / S.slow).toFixed(3) + ' s';
}
const spot = e => { const r = over.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1) * S.clip.W, y: clamp((e.clientY - r.top) / r.height, 0, 1) * S.clip.H }; };
function loupe(p) {
  const l = $('loupe'); l.hidden = !p; if (!p) return;
  const c = l.getContext('2d'), z = 264, w = S.clip.W / 9;
  c.fillStyle = '#000'; c.fillRect(0, 0, z, z); c.drawImage(v, p.x - w / 2, p.y - w / 2, w, w, 0, 0, z, z);
  c.strokeStyle = '#3ddc6f'; c.lineWidth = 2; c.beginPath(); c.moveTo(z / 2, 0); c.lineTo(z / 2, z); c.moveTo(0, z / 2); c.lineTo(z, z / 2); c.stroke();
  l.style.left = p.x < S.clip.W / 2 ? 'auto' : '10px'; l.style.right = p.x < S.clip.W / 2 ? '10px' : 'auto';
}
over.addEventListener('pointerdown', async e => {
  const h = e.target.closest('.h')?.dataset.h; if (!h || S.busy) return; e.preventDefault(); const p = spot(e);
  drag = { h, dx: S.geo[h].x - p.x, dy: S.geo[h].y - p.y, id: e.pointerId }; over.setPointerCapture(e.pointerId);
  // The toe is judged on the take-off frame and the heel on the landing frame.
  if (h === 'toe' || h === 'heel') { const m = S.marks[h === 'toe' ? 'a' : 'b']; if (m != null) { await seek(frameAt(m)); paint(); } }
});
over.addEventListener('pointermove', e => { if (!drag || e.pointerId !== drag.id) return; const p = spot(e); S.geo[drag.h] = { x: clamp(p.x + drag.dx, 0, S.clip.W), y: clamp(p.y + drag.dy, 0, S.clip.H) }; loupe(S.geo[drag.h]); touched(drag.h); paint(); results(); });
const drop = () => { if (!drag) return; const h = drag.h; drag = null; loupe(null); if (h[0] === 'g' || h[0] === 's') report(); paint(); };
over.addEventListener('pointerup', drop); over.addEventListener('pointercancel', drop);
function touched(h) { S.saved = false; if (h[0] === 'g') { S.set.gates = true; autoMarks(); } else if (h[0] === 's') S.set.scale = true; else S.set[h] = true; }

// ---------- playback
const nudge = n => show((S.now ?? 0) + S.dt * (n + .5));
$('back').onclick = () => nudge(-1); $('fwd').onclick = () => nudge(1);
$('seek').oninput = e => { const w = view(); peek(w.a + e.target.value * (w.b - w.a)); };
function tick() { if (v.paused || !S.clip) return; S.now = v.currentTime; paint(); requestAnimationFrame(tick); }
v.onplay = () => { if (S.clip) { $('play').textContent = 'Pause'; tick(); } }; v.onpause = () => $('play').textContent = 'Play';
$('play').onclick = () => { if (v.paused) { v.playbackRate = S.slow > 1 ? 1 : .5; v.play().catch(() => {}); } else v.pause(); };
addEventListener('keydown', e => {
  if (!S.clip || S.busy || e.target.closest('input,select,button,summary')) return;
  if (e.key === 'ArrowLeft') nudge(-1); else if (e.key === 'ArrowRight') nudge(1); else if (e.key === ' ') $('play').click(); else return; e.preventDefault();
});

// ---------- camera
let cam = null, facing = 'environment', recorder = null, shooting = 0;
async function openCam() {
  if (!navigator.mediaDevices?.getUserMedia) return say('This browser does not give the page a camera. Film with your camera app and choose the clip here.', true);
  try {
    cam?.getTracks().forEach(t => t.stop());
    cam = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } } });
    token++; v.pause(); S.clip = null; S.now = 0; v.removeAttribute('src'); v.srcObject = cam; v.hidden = false; $('scene').style.display = 'none'; over.hidden = true; await v.play();
    const f = cam.getVideoTracks()[0].getSettings(); $('stage').style.aspectRatio = `${v.videoWidth}/${v.videoHeight}`; $('stage').style.width = `min(100%, calc(72vh * ${v.videoWidth / v.videoHeight}))`;
    say(`Camera is live at ${Math.round(f.frameRate || 30)} frames per second. Get the athlete in view, then start recording.`); layout();
  } catch (e) {
    cam = null; layout();
    say(e.name === 'NotAllowedError' ? 'The camera was not allowed here. If you just allowed it, press the button again. Otherwise film with your camera app and choose the clip.' : 'No camera could be opened. Film with your camera app and choose the clip.', true);
  }
}
function closeCam() { shooting++; if (recorder?.state === 'recording') { recorder.onstop = null; recorder.stop(); } recorder = null; cam?.getTracks().forEach(t => t.stop()); if (cam) { v.srcObject = null; v.hidden = true; $('scene').style.display = ''; $('stage').style.aspectRatio = $('stage').style.width = ''; } cam = null; $('count').hidden = $('rec').hidden = true; $('shoot').textContent = 'Start recording'; layout(); }
let audio; const beep = (f, d = .12) => { try { audio ??= new AudioContext(); audio.resume(); const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; g.gain.value = .2; o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + d); } catch {} };
async function shoot() {
  if (recorder?.state === 'recording') return recorder.stop();
  if ($('shoot').textContent === 'Cancel') { shooting++; $('count').hidden = true; $('shoot').textContent = 'Start recording'; return; }
  const my = ++shooting; $('shoot').textContent = 'Cancel';
  for (let n = +$('delay').value; n > 0; n--) { $('count').hidden = false; $('count').textContent = n; beep(n > 3 ? 440 : 660); await wait(1000); if (my !== shooting) return; }
  $('count').hidden = true; beep(990, .4);
  const safari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent), kinds = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const type = (safari ? kinds.reverse() : kinds).find(t => MediaRecorder.isTypeSupported(t)), parts = [];
  try { recorder = new MediaRecorder(cam, { mimeType: type, videoBitsPerSecond: 8e6, videoKeyFrameIntervalDuration: 500 }); } catch { closeCam(); return say('This browser cannot record. Film with your camera app and choose the clip.', true); }
  recorder.ondataavailable = e => e.data.size && parts.push(e.data);
  recorder.onstop = () => { clearInterval(clock); beep(520, .3); $('slow').value = '1'; S.slowSet = 1; openClip(new Blob(parts, { type: recorder?.mimeType || type }), true); };
  const t0 = performance.now(), len = +$('len').value; recorder.start(); $('shoot').textContent = 'Stop now'; $('rec').hidden = false;
  const clock = setInterval(() => { if (my !== shooting) return clearInterval(clock); const s = (performance.now() - t0) / 1000; $('rec').textContent = 'Recording ' + Math.max(0, len - s).toFixed(1) + ' s'; if (s >= len && recorder.state === 'recording') recorder.stop(); }, 100);
}
$('cam').onclick = openCam; $('camoff').onclick = () => { closeCam(); say(''); }; $('shoot').onclick = shoot;
$('flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; openCam(); };
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('slow').value = '0'; S.slowSet = 0; openClip(f); } };
$('again').onclick = () => analyse();

// ---------- saved results: the person's private rows when signed in, this browser otherwise
let col = null;
(async () => {
  S.rows = store.get('rows', []); log();
  const [db, user] = await Promise.all([window.claude?.use('db'), window.claude?.use('user')]).catch(() => []);
  const id = db && user && await user.id(); if (!id) { $('lognote').textContent = 'Results are kept in this browser only.'; return; }
  const c = db.collection('data/users/' + id);
  c.onSnapshot(async s => {
    const first = !col; if (first && s.metadata?.fromCache) return; col = c;
    S.rows = s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.at - b.at); log();
    if (first) { const local = store.get('rows', []); for (const r of local) if (!S.rows.some(q => q.id === r.id)) await c.doc(r.id).set(r); store.set('rows', []); }
  }, () => { $('lognote').textContent = 'Saved results could not be loaded. New ones are kept in this browser.'; });
})().catch(console.error);
const put = r => { if (col) return col.doc(r.id).set(r); S.rows.push(r); store.set('rows', S.rows); };
const del = r => { if (col) return col.doc(r.id).delete(); S.rows = S.rows.filter(q => q.id !== r.id); store.set('rows', S.rows); };
$('save').onclick = async () => {
  const m = measure(); if (!m?.value) return; const name = $('athlete').value.trim() || 'Unnamed'; store.set('athlete', $('athlete').value);
  const r = { id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), test: S.test, athlete: name.slice(0, 60), value: m.value, time: m.time, fps: Math.round(S.slow / S.dt) };
  if (m.distance) r.distance = m.distance; if (m.peak) r.peak = m.peak; if (S.test === 'sprint') r.start = S.manual.a ? 'hand' : S.run?.standing && S.clock === 'move' ? 'standing' : 'moving';
  $('save').disabled = true;
  try { await put(r); S.saved = true; $('who').dataset.v = r.athlete; log(); results(); $('lognote').textContent = `Saved for ${r.athlete}.`; } catch { $('save').disabled = false; $('lognote').textContent = 'That did not save. Try again.'; say('The result did not save. Try again.', true); }
};
function log() {
  $('logt').textContent = TESTS[S.test].name + ' results';
  const names = [...new Set(S.rows.map(r => String(r.athlete)))].sort(), w = $('who'), cur = names.includes(w.dataset.v) ? w.dataset.v : '';
  w.replaceChildren(new Option('Everyone', ''), ...names.map(n => new Option(n, n))); w.value = cur; w.hidden = names.length < 2; $('names').replaceChildren(...names.map(n => new Option(n)));
  const sprint = S.test === 'sprint', mine = S.rows.filter(r => r.test === S.test && (!cur || r.athlete === cur)), dn = r => distName(+r.distance);
  // Times only compare over the same distance.
  const wd = $('whichd'), ds = sprint ? [...new Map(mine.map(r => [dn(r), +r.distance])).entries()].sort((a, b) => a[1] - b[1]).map(x => x[0]) : [], pick = ds.includes(wd.dataset.v) ? wd.dataset.v : '';
  wd.replaceChildren(new Option('All distances', ''), ...ds.map(n => new Option(n, n))); wd.value = pick; wd.hidden = ds.length < 2;
  const rows = mine.filter(r => !pick || dn(r) === pick), key = r => r.athlete + (sprint ? '|' + dn(r) : ''), top = {}; rows.forEach(r => { const k = sprint ? dn(r) : ''; top[k] = Math.max(top[k] ?? 0, +r.value); }); $('csv').hidden = !S.rows.length;
  const best = {}; rows.forEach(r => { if (!(best[key(r)]?.value >= r.value)) best[key(r)] = r; });
  const box = $('rows'); box.replaceChildren(); if (!rows.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Saved results appear here, with each athlete’s best in green.'; box.append(p); return; }
  for (const r of [...rows].reverse()) {
    const d = document.createElement('div'), pb = best[key(r)] === r; d.className = 'r' + (pb ? ' pb' : '');
    d.innerHTML = '<div><b style="text-align:left"></b><span></span></div><div class="t"><i></i></div><b></b><button>×</button>';
    const [n, u] = sprint ? [(+r.time).toFixed(2), 's'] : fmt(r.test, +r.value); d.querySelector('b').textContent = r.athlete;
    d.querySelector('span').textContent = new Date(r.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + (sprint ? `, ${dn(r)}, ${fmt('sprint', +r.value).join(' ')}` : '') + (pb ? ', best' : '');
    d.querySelector('i').style.width = r.value / top[sprint ? dn(r) : ''] * 100 + '%'; d.children[2].textContent = n + (u ? ' ' + u : '');
    const x = d.querySelector('button'); x.setAttribute('aria-label', `Delete ${r.athlete}, ${n} ${u}`);
    x.onclick = async () => { try { await del(r); log(); const t = $('lognote'), b = document.createElement('button'); t.textContent = 'Deleted. '; b.className = 'btn'; b.textContent = 'Undo'; b.onclick = async () => { await put(r); t.textContent = 'Restored.'; log(); }; t.append(b); } catch { $('lognote').textContent = 'That did not delete. Try again.'; } };
    box.append(d);
  }
}
$('whichd').onchange = e => { e.target.dataset.v = e.target.value; log(); };
$('who').onchange = e => { e.target.dataset.v = e.target.value; log(); };
$('csv').onclick = async () => {
  const q = s => { s = String(s ?? ''); if (/^[=+@-]/.test(s) && isNaN(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const text = [['date', 'athlete', 'test', 'result', 'unit', 'time_s', 'distance_m', 'top_speed_mps', 'start', 'fps'], ...S.rows.map(r => [new Date(r.at).toLocaleString('sv'), r.athlete, r.test, (+r.value).toFixed(3), r.test === 'sprint' ? 'm/s' : 'm', (+r.time).toFixed(3), r.distance, r.peak?.toFixed(2), r.start, r.fps])].map(r => r.map(q).join(',')).join('\n');
  const note = $('lognote'), dl = await window.claude?.use('downloads').catch(() => null);
  try { if (dl) await dl.save({ filename: 'sprint-and-jump-results.csv', data: text });
    else if (!window.claude) { const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' })); l.download = 'sprint-and-jump-results.csv'; l.click(); setTimeout(() => URL.revokeObjectURL(l.href), 5000); }
    else { await navigator.clipboard.writeText(text); note.textContent = 'Copied as CSV. Paste it into a spreadsheet.'; } } catch { note.textContent = 'The export was not saved.'; }
};

// ---------- page state
const DU = () => S.test === 'sprint' ? [.9144, 'yards'] : [FT, 'feet'];
function layout() {
  const t = TESTS[S.test], busy = S.busy > 0;
  document.body.classList.toggle('live', !!S.clip || !!cam); $('giant').textContent = t.name; $('intro').textContent = S.test === 'sprint' ? 'Every run starts at 0. Pick how far it goes, such as 20 m, 40 yards or 100 m, and put a cone at the start and the finish. The app follows the body, times it from start to finish, and gives you your time, splits and speed.' : 'Film a jump. The app follows the body, finds the moment the feet leave and touch the floor, and gives you the ' + (S.test === 'broad' ? 'distance.' : 'height.');
  for (const k in TESTS) { $('tab-' + k).setAttribute('aria-selected', k === S.test); $('tab-' + k).disabled = busy; }
  over.hidden = !S.clip; over.toggleAttribute('hidden', !S.clip); $('steps').hidden = !S.clip; $('live').hidden = !cam; $('source').hidden = !!cam; $('trim').hidden = !S.clip; $('again').textContent = follow() ? 'Use this part' : S.scanned ? 'Scan again' : 'Scan this part'; $('fromhere').disabled = $('tohere').disabled = $('again').disabled = $('slow').disabled = $('fps').disabled = busy;
  $('steps').querySelectorAll('button,input').forEach(b => b.disabled = busy);
  if (!S.clip && !cam) { v.hidden = true; $('scene').style.display = ''; $('stage').style.aspectRatio = $('stage').style.width = ''; }
  $('scene').innerHTML = scenes[S.test](distName(S.dist.sprint)); $('scene').setAttribute('aria-label', `How to frame a ${t.name.toLowerCase()} from the side`);
  const sprint = S.test === 'sprint', preset = MARKS.find(([m]) => Math.abs(m - S.dist.sprint) < .02), own = sprint && (!preset || S.own);
  $('how').innerHTML = (follow() ? t.follow : t.how).map(h => `<li>${h}</li>`).join('');
  $('plan').hidden = !sprint; $('film').value = S.film; $('clock').value = S.clock; $('clockbox').hidden = follow(); $('film').disabled = $('clock').disabled = busy;
  $('chips').innerHTML = [...MARKS.map(([m, n]) => [m, n, !own && preset?.[0] === m]), ['own', 'Other', own]].map(([m, n, on]) => `<button class="btn" data-m="${m}" aria-pressed="${on}">${n}</button>`).join('');
  $('planhint').textContent = follow() ? 'You set the start and finish by hand. Works for any distance.' : S.dist.sprint > 45 ? 'Both cones have to fit in one still shot, which makes the runner very small at this distance. Following the runner is usually better.' : 'Shorter distances become splits. Longer ones are estimated from the run when it starts from a standstill.';
  $('distbox').hidden = sprint ? !own : !t.lab; if (t.lab) { const [f, u] = imp() ? DU() : [1, 'metres']; $('distlab').textContent = `${t.lab} (${u})`; if (document.activeElement !== $('dist')) $('dist').value = +(S.dist[S.test] / f).toFixed(3); }
  $('cam').textContent = S.clip ? 'Record another' : 'Use this device’s camera';
  $('cap').textContent = `Longest part scanned for ${S.test === 'sprint' ? distName(S.dist.sprint) : 'a jump'}: ${secs(cap())}${S.test === 'sprint' ? '' : ' of clip'}. Longer videos are fine, you pick the part to scan.`;
  drawTrim(); results(); paint();
}
for (const k in TESTS) $('tab-' + k).onclick = () => {
  if (S.test === k) return; S.test = k; store.set('test', k); S.marks = {}; S.manual = {}; S.set = {}; S.saved = false; if (S.clip) { defaults(); if (k === 'sprint' ? S.samples.length || follow() : S.jump) { fitTrim(); autoMarks(); if (S.samples.length) report(); } else { S.scanned = false; S.samples = []; fitTrim(); say('Pick the part to scan.'); } } layout(); log();
};
$('units').value = S.units; $('units').onchange = e => { S.units = e.target.value; store.set('units', S.units); layout(); log(); };
$('dist').oninput = e => { S.dist[S.test] = e.target.value * (imp() ? DU()[0] : 1); store.set('dist', S.dist); S.saved = false; if (S.clip && S.test === 'sprint') { autoMarks(); if (!S.scanned) replan(); paint(); } results(); };
$('chips').onclick = e => { const m = e.target.dataset.m; if (!m) return; S.own = m === 'own'; if (!S.own) { S.dist.sprint = +m; store.set('dist', S.dist); } S.saved = false; if (S.clip) { autoMarks(); if (!S.scanned) replan(); } layout(); if (S.own) $('dist').focus(); };
$('film').onchange = e => { S.film = e.target.value; store.set('film', S.film); S.saved = false; if (S.clip) { S.marks = {}; S.manual = {}; S.run = null; if (follow() && S.scanned) analyse(); else if (S.samples.length) { autoMarks(); report(); } else { S.scanned = false; say('Pick the part to scan.'); } } layout(); };
$('clock').onchange = e => { S.clock = e.target.value; store.set('clock', S.clock); S.saved = false; if (S.clip) { autoMarks(); report(); } layout(); };
$('slow').onchange = e => { S.slowSet = +e.target.value; S.saved = false; replan(); if (S.clip && S.scanned) analyse(); else { S.slow = S.slowSet || 1; layout(); } };
$('fps').onchange = e => { S.dt = +e.target.value ? 1 / e.target.value : S.autoDt ?? 1 / 30; if (S.clip && S.scanned) analyse(); };
$('athlete').value = store.get('athlete', '');
new ResizeObserver(() => { paint(); if (S.clip) results(); }).observe($('stage'));
layout();
