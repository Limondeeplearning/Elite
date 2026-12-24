// Finds the person in a frame. MediaPipe runs in the browser, so video never leaves the device.
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };

// MediaPipe wants its two model files bundled as one "task" file (a zip with no compression).
function bundle(files) {
  const body = [], dir = []; let off = 0;
  for (const [name, data] of files) {
    const n = new TextEncoder().encode(name), crc = crc32(data);
    const head = (central) => {
      const v = new DataView(new ArrayBuffer(central ? 46 : 30)); let p = 0;
      const u16 = x => { v.setUint16(p, x, true); p += 2; }, u32 = x => { v.setUint32(p, x, true); p += 4; };
      u32(central ? 0x02014b50 : 0x04034b50); if (central) u16(20);
      u16(20); u16(0); u16(0); u16(0); u16(33); u32(crc); u32(data.length); u32(data.length); u16(n.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(off); }
      return new Uint8Array(v.buffer);
    };
    dir.push(head(true), n); body.push(head(false), n, data); off += 30 + n.length + data.length;
  }
  const dl = dir.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, dl, true); e.setUint32(16, off, true);
  const all = [...body, ...dir, new Uint8Array(e.buffer)], out = new Uint8Array(off + dl + 22); let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

// The host serves no .tflite files, so the weights are stored as base64 text in JSON.
const weights = b => { const s = atob(JSON.parse(new TextDecoder().decode(b)).base64), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };

const url = f => new URL('vendor/' + f, document.baseURI).href;
const SIZES = { 'pose_detector.json': 3945546, 'pose_landmarks_detector.json': 8585328, 'vision_wasm_internal.wasm': 9574032 };
let loading;
export function loadPose(onProgress) {
  return loading ??= (async () => {
    const got = {}, total = Object.values(SIZES).reduce((a, b) => a + b);
    const get = async f => {
      const r = await fetch(url(f)); if (!r.ok) throw new Error(f + ' ' + r.status);
      const rd = r.body.getReader(), parts = []; let n = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; got[f] = n; onProgress?.(Math.min(1, Object.values(got).reduce((a, b) => a + b) / total)); }
      const out = new Uint8Array(n); let p = 0; for (const a of parts) { out.set(a, p); p += a.length; } return out;
    };
    const [lib, wasm, ...models] = await Promise.all([import(url('vision_bundle.mjs')), get('vision_wasm_internal.wasm'), get('pose_detector.json'), get('pose_landmarks_detector.json')]);
    const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    return lib.PoseLandmarker.createFromOptions({ wasmLoaderPath: url('vision_wasm_internal.js'), wasmBinaryPath: wasmUrl }, {
      baseOptions: { modelAssetBuffer: bundle([['pose_detector.tflite', weights(models[0])], ['pose_landmarks_detector.tflite', weights(models[1])]]), delegate: 'CPU' },
      // Still-image mode: video mode smooths over time, which would shift take-off and landing.
      runningMode: 'IMAGE', numPoses: 1, minPoseDetectionConfidence: .4, minPosePresenceConfidence: .4
    });
  })().catch(e => { loading = null; throw e; });
}

const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
function look(model, src, r) {
  const k = Math.min(1, 640 / Math.max(r.w, r.h));
  cv.width = Math.round(r.w * k); cv.height = Math.round(r.h * k);
  cx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, cv.width, cv.height);
  const lm = model.detect(cv).landmarks[0];
  return lm && lm.map(p => ({ x: r.x + p.x * r.w, y: r.y + p.y * r.h, v: p.visibility ?? 1 }));
}
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export function describe(lm) {
  const sh = mid(lm[11], lm[12]), hip = mid(lm[23], lm[24]), ank = mid(lm[27], lm[28]), feet = [29, 30, 31, 32].map(i => lm[i]);
  return { lm, x: (sh.x + hip.x) / 2, y: (sh.y + hip.y) / 2, foot: Math.max(...feet.map(p => p.y)),
    size: Math.hypot(sh.x - hip.x, sh.y - hip.y) + Math.hypot(hip.x - ank.x, hip.y - ank.y),
    minX: Math.min(...feet.map(p => p.x)), maxX: Math.max(...feet.map(p => p.x)) };
}
const sane = (d, W, H) => d.size > H * .04 && d.x > -20 && d.x < W + 20 && Math.min(d.lm[11].v + d.lm[12].v, d.lm[23].v + d.lm[24].v) > .8;

// Looks near the last position first; a runner far from the camera is too small to find in the full frame.
export function findPerson(model, src, W, H, last, deep) {
  const tries = [];
  if (last) { const s = Math.max(last.size * 2.6, 120); tries.push({ x: last.x - s / 2, y: last.y - s * .45, w: s, h: s }); }
  tries.push({ x: 0, y: 0, w: W, h: H });
  if (deep) for (const f of [.6, .35]) { const s = Math.min(W, H) * f * 1.4, n = Math.ceil(W / s * 1.5), m = Math.max(1, Math.ceil(H / s * 1.2));
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) tries.push({ x: n > 1 ? (W - s) * i / (n - 1) : 0, y: m > 1 ? (H - s) * j / (m - 1) : (H - s) / 2, w: s, h: s }); }
  for (const r of tries) {
    const x = Math.max(0, r.x), y = Math.max(0, r.y), box = { x, y, w: Math.min(W, r.x + r.w) - x, h: Math.min(H, r.y + r.h) - y };
    if (box.w < 40 || box.h < 40) continue;
    const lm = look(model, src, box); if (!lm) continue;
    const d = describe(lm);
    if (sane(d, W, H) && !(last && r === tries[0] && (d.size < last.size * .5 || d.size > last.size * 2))) return d;
  }
  return null;
}
