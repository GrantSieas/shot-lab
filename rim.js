// Did the ball go in? Watches a small picture around the hoop for something moving that is
// the size of a ball, follows it, and checks where it crosses the height of the rim.
// Pictures are scaled so the rim is RIM pixels from its centre to its edge; a ball is then
// about half as wide as the rim, so its size on screen is known.
export const RIM = 9.4, SPAN = 6.6; // the picture reaches SPAN rim-radii each way from the hoop
const BALL = RIM * 2 * 0.53, MOVED = 26, SEEN = 0.42;

export const EYE = Math.round(RIM * SPAN * 2); // the picture's side, in pixels

// Cut the square around the hoop out of a video. hoop: { x, y, r } in video pixels.
export function eye(canvas, source, hoop) {
  if (canvas.width !== EYE) canvas.width = canvas.height = EYE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }), half = hoop.r * SPAN;
  ctx.fillRect(0, 0, EYE, EYE);
  ctx.drawImage(source, hoop.x - half, hoop.y - half, half * 2, half * 2, 0, 0, EYE, EYE);
  return ctx.getImageData(0, 0, EYE, EYE).data;
}
export const judgeEye = (clip) => judge(clip, EYE, EYE, { x: EYE / 2, y: EYE / 2 });

// Has the hoop moved in the picture? Slides the first view of it over the latest one.
// Returns the shift in rim-radii and how well it matched (1 is perfect).
const PATCH = 28, REACH = 14, grey = (px, x, y) => { const i = (y * EYE + x) * 4; return px[i] + px[i + 1] * 2 + px[i + 2]; };
export function shifted(first, latest) {
  const c = EYE >> 1, a = []; let best = { match: -1, x: 0, y: 0 };
  for (let y = -PATCH; y < PATCH; y += 2) for (let x = -PATCH; x < PATCH; x += 2) a.push(grey(first, c + x, c + y));
  const ma = a.reduce((s, v) => s + v, 0) / a.length, va = Math.sqrt(a.reduce((s, v) => s + (v - ma) ** 2, 0)) || 1;
  for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
    let n = 0, sum = 0, sq = 0, dot = 0;
    for (let y = -PATCH; y < PATCH; y += 2) for (let x = -PATCH; x < PATCH; x += 2) { const v = grey(latest, c + x + dx, c + y + dy); sum += v; sq += v * v; dot += v * a[n++]; }
    const match = (dot - sum * ma) / (va * (Math.sqrt(Math.max(1, sq - sum * sum / n))));
    if (match > best.match) best = { match, x: dx / RIM, y: dy / RIM };
  }
  return best;
}

// frames: [{ t, px }], px RGBA or RGB bytes, w × h; hoop: { x, y } in those pixels
export function judge(frames, w, h, hoop, step = frames.length && frames[0].px.length / (w * h)) {
  if (frames.length < 6) return { result: 'unsure', why: 'too few pictures' };
  const back = still(frames, w * h, step), moved = Math.max(MOVED, grain(frames, back, w * h, step) * 1.5), spots = frames.map((f) => find(f.px, back, w, h, step, moved));
  const path = follow(frames, spots).map((p) => ({ t: p.t, x: (p.x - hoop.x) / RIM, y: (p.y - hoop.y) / RIM, s: p.s }));
  return { ...verdict(path), path };
}

// The scene without the ball: the middle value of each pixel over the shot.
function still(frames, n, step) {
  const pick = frames.filter((_, i) => i % Math.max(1, Math.floor(frames.length / 21)) === 0), out = new Uint8Array(n * 3), v = new Uint8Array(pick.length);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { for (let k = 0; k < pick.length; k++) v[k] = pick[k].px[i * step + c]; v.sort(); out[i * 3 + c] = v[v.length >> 1]; }
  return out;
}

// How much a pixel changes with nothing happening: camera grain, worse in poor light.
function grain(frames, back, n, step) {
  const count = new Uint32Array(256); let total = 0;
  for (let k = 0; k < frames.length; k += 5) for (let i = 0; i < n; i += 7) { let d = 0; for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(frames[k].px[i * step + c] - back[i * 3 + c])); count[d]++; total++; }
  let seen = 0; for (let d = 0; d < 256; d++) { seen += count[d]; if (seen > total * 0.85) return d; }
}

// Places where a ball-sized patch changed but its surroundings did not.
function find(px, back, w, h, step, moved) {
  const sum = new Float32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { const i = y * w + x;
    const d = Math.max(Math.abs(px[i * step] - back[i * 3]), Math.abs(px[i * step + 1] - back[i * 3 + 1]), Math.abs(px[i * step + 2] - back[i * 3 + 2]));
    row += d > moved ? 1 : 0; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; } }
  const box = (x0, y0, x1, y1) => { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w, x1); y1 = Math.min(h, y1); return sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]; };
  const r = Math.round(BALL * 0.4), R = Math.round(BALL * 0.85), inner = (2 * r + 1) ** 2, ring = (2 * R + 1) ** 2 - inner, all = [];
  for (let y = r; y < h - r; y++) for (let x = r; x < w - r; x++) { const a = box(x - r, y - r, x + r + 1, y + r + 1); if (a < inner * SEEN) continue;
    const s = a / inner - 0.8 * (box(x - R, y - R, x + R + 1, y + R + 1) - a) / ring; if (s > SEEN) all.push({ x, y, s }); }
  all.sort((a, b) => b.s - a.s);
  const best = []; for (const p of all) { if (best.length === 5) break; if (best.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > BALL * 0.7)) best.push(p); }
  return best;
}

// The chain of places with the most evidence that a real ball could have moved through.
function follow(frames, spots) {
  const nodes = [];
  frames.forEach((f, i) => { for (const p of spots[i]) { const n = { ...p, t: f.t, i, total: p.s, from: null };
    for (let k = nodes.length - 1; k >= 0 && f.t - nodes[k].t < 0.34; k--) { const q = nodes[k]; if (q.i === i) continue; const dt = f.t - q.t, d = Math.hypot(p.x - q.x, p.y - q.y) / RIM;
      if (d > 1 + 26 * dt) continue; const total = q.total + p.s - 0.12 * d - 0.4 * dt; if (total > n.total) { n.total = total; n.from = q; } }
    nodes.push(n); } });
  let n = nodes.reduce((a, b) => (!a || b.total > a.total ? b : a), null); const path = []; for (; n; n = n.from) path.unshift(n);
  return path;
}

// Distances are in rim-radii from the middle of the rim; y grows downwards.
function verdict(path) {
  if (path.length < 4) return { result: 'unsure', why: 'ball not seen' };
  let near = Infinity;
  for (const p of path) near = Math.min(near, Math.hypot(p.x, p.y));
  for (let i = path.length - 1; i > 0; i--) { const a = path[i - 1], b = path[i]; if (!(a.y < 0 && b.y >= 0)) continue; // the last time it came down past the rim
    const at = a.x + (b.x - a.x) * -a.y / (b.y - a.y), low = path.slice(i).find((p) => p.y > 2.1);
    if (Math.abs(at) > 1.35) return { result: 'miss', why: 'came down outside the rim', at };
    if (!low) return { result: 'unsure', why: 'lost at the net', at };
    if (Math.abs(at) < 0.95 && Math.abs(low.x) < 1.5) return { result: 'make', why: 'went through', at, low: low.x, took: low.t - b.t };
    return { result: 'unsure', why: 'too close to call', at, low: low.x }; }
  const end = path.at(-1);
  // A bounce away has to be followed without gaps, all the way from the hoop.
  const after = path.slice(path.findIndex((p) => Math.hypot(p.x, p.y) === near)), gap = after.length > 1 ? (end.t - after[0].t) / (after.length - 1) : 1;
  if (near < 2.5 && after.length > 4 && gap < 0.09 && end.y < 0 && Math.abs(end.x) > 5) return { result: 'miss', why: 'bounced away', near };
  return { result: 'unsure', why: 'lost sight of the ball', near };
}
