// The ball from hand to hoop: follows it, works out the real throw in space, and draws it.
// A throw obeys gravity, and a ball and a rim have known sizes, so the picture alone is
// enough to place the ball in metres, even when the camera is not exactly side-on.
import { eye, judgeEye } from './rim.js';

const G = 9.81, BALL = 0.24, RIM = 0.2286, VIEW = 640;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ---------- following ----------
// Looks at a zoomed square that travels with the ball. find(canvas) returns boxes; look(t)
// puts the video at time t and returns something to draw. Times are seconds in the video.
export async function followBall({ frames, times, release, hand, hoop, size, canvas, find, look, onProgress, check }) {
  const lm = frames[release].lm, t0 = frames[release].t, wrist = lm[hand === 'left' ? 15 : 16], ys = lm.map((p) => p.y), tall = Math.max(...ys) - Math.min(...ys);
  const toward = Math.sign(hoop.x - wrist.x) || 1, samples = [], pts = [];
  let last = { t: t0, x: wrist.x, y: wrist.y - tall * 0.05 }, v = { x: toward * tall * 1.2, y: -tall * 1.2 }, lost = 0, looked = -1;
  canvas.width = canvas.height = VIEW;
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < frames.length; i++) {
    const t = frames[i].t, u = t - t0;
    if (u < -0.1) continue;
    if (u > 2) break;
    if (t - looked < (u < 0.36 ? 0.028 : 0.058)) continue; // often near the hand, then 15 looks a second
    looked = t; check?.();
    const dt = Math.max(0, t - last.t), px = last.x + v.x * dt, py = last.y + v.y * dt + (pts.length > 2 ? 1.7 * tall * dt * dt : 0);
    const S = tall * (pts.length > 3 && !lost ? 0.85 : 1.05), k = S / VIEW;
    const picture = await look(times[i]);
    ctx.fillRect(0, 0, VIEW, VIEW);
    ctx.drawImage(picture, px - S / 2, py - S / 2, S, S, 0, 0, VIEW, VIEW);
    const hits = (await find(canvas)).map((b) => ({ t, x: px - S / 2 + (b.x + b.w / 2) * k, y: py - S / 2 + (b.y + b.h / 2) * k, w: (b.w + b.h) / 2 * k, p: b.p }));
    if (u < 0.36) samples.push({ t, hits });
    const worth = (q) => 2 * q.d / tall - q.p, near = hits.map((q) => ({ ...q, d: Math.hypot(q.x - px, q.y - py) })).filter((q) => q.d < tall * 0.32 && q.w < tall * 0.2).sort((a, b) => worth(a) - worth(b))[0];
    onProgress?.(Math.min(1, (u + 0.1) / 1.2));
    if (near) {
      const e = pts.at(-Math.min(3, pts.length)); pts.push({ ...near, u }); last = near; lost = 0;
      if (e) v = { x: (near.x - e.x) / (t - e.t), y: (near.y - e.y) / (t - e.t) + 1.7 * tall * (t - e.t) };
    } else if (++lost > 3 && pts.length > 5) break;
    if (pts.length > 6 && Math.hypot(last.x - hoop.x, last.y - hoop.y) < hoop.r * 1.2) break; // the hoop watcher takes over
    if (last.x < 0 || last.x > size[0] || last.y > size[1]) break;
  }
  return { samples, pts, t0 };
}

// The ball around the hoop, 30 looks a second, with the make or miss verdict.
export async function watchRim({ t0, hoop, until, canvas, look, check }) {
  const clip = [];
  for (let t = t0 + 0.2; t < Math.min(t0 + 3.4, until); t += 1 / 30) { check?.(); const s = await look(t); clip.push({ t: look.at ?? t, px: eye(canvas, s, hoop) }); }
  const verdict = judgeEye(clip);
  return { ...verdict, path: (verdict.path ?? []).map((p) => ({ u: p.t - t0, x: hoop.x + p.x * hoop.r, y: hoop.y + p.y * hoop.r })),
    clip: verdict.result === 'unsure' ? clip.filter((_, i) => i % 3 === 0).map((c) => c.px) : null };
}

// ---------- the throw in space ----------
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => Float64Array.from([...r, b[i]])), x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; if (f) for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
  }
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x;
}
const place = (q, o, u, tilt) => { const s = G * u * u / 2; return [q[o] + q[o + 3] * u, q[o + 1] + q[o + 4] * u + s * Math.cos(tilt), q[o + 2] + q[o + 5] * u + s * Math.sin(tilt)]; };
// Where a throw comes down through the height of the rim at P.
function crossing(q, o, P, down) {
  const V = [q[o + 3], q[o + 4], q[o + 5]], vd = dot(V, down), h = V.map((v, k) => v - vd * down[k]), vh = Math.hypot(...h), dir = h.map((v) => v / vh);
  const drop = dot(P, down) - dot([q[o], q[o + 1], q[o + 2]], down), disc = vd * vd + 2 * G * drop;
  if (!(disc >= 0) || !(vh > 0)) return null;
  const u = (-vd + Math.sqrt(disc)) / G, off = [0, 1, 2].map((k) => q[o + k] + V[k] * u + G * u * u / 2 * down[k] - P[k]);
  const across = [down[1] * dir[2] - down[2] * dir[1], down[2] * dir[0] - down[0] * dir[2], down[0] * dir[1] - down[1] * dir[0]];
  return { u, vd, vh, dir, drop, long: dot(off, dir), side: dot(off, across) };
}

// shots: lists of { u, x, y, w }; hoops: one { x, y, r } each. The lens, the camera's tilt
// and two size biases are shared, since the camera does not change within a session.
// lens is the focal length as a share of the picture's longer side: a phone's main camera.
export function fitThrows(shots, hoops, W, H, { lens = 0.79, lensSd = 0.07, camera = null } = {}) {
  const S = 4, long = Math.max(W, H), px = long / 1600, cx = W / 2, cy = H / 2, q = camera ? [...camera] : [lens, -0.06, 1, 1], held = [...q];
  for (const pts of shots) {
    const a = pts[0], b = pts.at(-1), f = q[0] * long, Z = f * BALL / a.w, Z2 = f * BALL / b.w, d = b.u - a.u, X = (a.x - cx) * Z / f, Y = (a.y - cy) * Z / f;
    q.push(X, Y, Z, ((b.x - cx) * Z2 / f - X) / d, ((b.y - cy) * Z2 / f - Y) / d - G * d / 2, (Z2 - Z) / d);
  }
  const rimAt = (q, h) => { const Z = q[0] * long * RIM * q[3] / h.r, f = q[0] * long; return [(h.x - cx) * Z / f, (h.y - cy) * Z / f, Z]; };
  const miss = (q, robust) => {
    const f = q[0] * long, down = [0, Math.cos(q[1]), Math.sin(q[1])];
    const r = camera ? held.map((v, i) => (q[i] - v) / 1e-4) : [(q[0] - lens) / lensSd, (q[1] + 0.06) / 0.2, (q[2] - 1) / 0.04, (q[3] - 1) / 0.05];
    shots.forEach((pts, i) => {
      const o = S + 6 * i, c = crossing(q, o, rimAt(q, hoops[i]), down);
      r.push(c ? c.long / 0.25 : 4, c ? c.side / 0.12 : 4); // people aim at the hoop
      for (const p of pts) {
        const [x, y, z] = place(q, o, p.u, q[1]);
        for (const v of [(cx + f * x / z - p.x) / px, (cy + f * y / z - p.y) / px, (f * BALL / z * q[2] - p.w) / (2 * px)]) r.push(robust && Math.abs(v) > 2.5 ? Math.sign(v) * Math.sqrt(2.5 * Math.abs(v)) : v);
      }
    });
    return r;
  };
  const total = (r) => r.reduce((s, v) => s + v * v, 0);
  for (const robust of [false, true]) {
    let lam = 1e-3, r = miss(q, robust), cost = total(r);
    for (let step = 0; step < 80; step++) {
      const J = q.map((v, j) => { const d = 1e-5 * Math.max(1, Math.abs(v)), z = [...q]; z[j] += d; return miss(z, robust).map((a, i) => (a - r[i]) / d); });
      const A = J.map((a) => J.map((b) => dotAll(a, b))), g = J.map((a) => -dotAll(a, r));
      let better = false, small = false;
      for (let t = 0; t < 8 && !better; t++) {
        const d = solve(A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) + 1e-9 : v))), g), z = q.map((v, i) => v + d[i]), rz = miss(z, robust), c = total(rz);
        if (c < cost) { better = true; small = cost - c < 1e-6 * cost; q.splice(0, q.length, ...z); r = rz; cost = c; lam /= 5; } else lam *= 5;
      }
      if (!better || small) break;
    }
  }
  const f = q[0] * long, tilt = q[1], down = [0, Math.cos(tilt), Math.sin(tilt)];
  return { camera: q.slice(0, S), throws: shots.map((pts, i) => {
    const o = S + 6 * i, hoop = hoops[i], c = crossing(q, o, rimAt(q, hoop), down);
    if (!c) return null;
    const mine = q.slice(o, o + 6), at = (u) => { const [x, y, z] = place(mine, 0, u, tilt); return { x: cx + f * x / z, y: cy + f * y / z, w: f * BALL / z, z }; };
    // the landing point is read where the ball passes the rim's height in the picture
    let a = c.u - 0.25; while (a < c.u + 0.25 && at(a).y < hoop.y) a += 0.001;
    const off = Math.sqrt(pts.reduce((s, p) => { const z = at(p.u); return s + (z.x - p.x) ** 2 + (z.y - p.y) ** 2; }, 0) / pts.length) / long * 1000;
    return { at, off, entry: Math.atan2(c.vd + G * c.u, c.vh) * 180 / Math.PI, peak: c.drop + c.vd * c.vd / (2 * G), landing: (at(a).x - hoop.x) * at(a).z / f / c.dir[0], top: -c.vd / G, rim: c.u };
  }) };
}
const dotAll = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Some videos repeat a picture when the camera falls behind, which shifts every later time by
// one frame. Tries the shift at each point and keeps the one that turns the track into a throw.
function unrepeat(pts, refit, before, frame) {
  let best = { f: before, pts };
  for (let i = 1; i < pts.length; i++) {
    const moved = pts.map((p, j) => (j < i ? p : { ...p, u: p.u - frame, late: frame })), f = refit(moved);
    if (f && f.off < (best.f?.off ?? Infinity) * 0.6) best = { f, pts: moved }; else if (f && best.pts !== pts && f.off < best.f.off) best = { f, pts: moved };
  }
  return best;
}

// tracks: [{ t0, pts, path, hoop }] from followBall and watchRim. Returns one flight or null
// for each: { t0, line, top, hit, entry, peak, landing }. Flights that do not behave like a
// thrown ball are refused.
export function workOut(tracks, W, H, frame = 1 / 30, guess = {}) {
  const clean = tracks.map((k) => k.pts.filter((p) => p.p >= 0.35 && p.u > 0.02 && Math.hypot(p.x - k.hoop.x, p.y - k.hoop.y) > k.hoop.r * 1.5).map((p) => ({ ...p, late: 0 })));
  const ok = tracks.map((_, i) => i).filter((i) => clean[i].length >= 8 && clean[i].at(-1).u - clean[i][0].u > 0.4), out = tracks.map(() => null), GOOD = 1;
  if (!ok.length) return out;
  const run = (list, o) => fitThrows(list.map((i) => clean[i]), list.map((i) => tracks[i].hoop), W, H, { ...guess, ...o });
  // the camera is worked out from up to eight shots that fit well, then every shot is placed with it
  let first = ok.slice(0, 8), { camera, throws } = run(first); const well = first.filter((_, n) => throws[n]?.off < GOOD);
  if (well.length && well.length < first.length) ({ camera } = run(first = well));
  for (const i of ok) {
    let [f] = run([i], { camera }).throws;
    if (!(f?.off < GOOD)) { const best = unrepeat(clean[i], (pts) => fitThrows([pts], [tracks[i].hoop], W, H, { camera }).throws[0], f, frame); f = best.f; clean[i] = best.pts; }
    if (f && f.off < 2.5 && f.entry > 15 && f.entry < 80 && f.peak > 0.05 && f.peak < 5 && Math.abs(f.landing) < 1.5) out[i] = { t0: tracks[i].t0, hoop: tracks[i].hoop, entry: f.entry, peak: f.peak, landing: f.landing, ...trace(f, tracks[i], clean[i]) };
  }
  return out;
}

// The free flight until the ball is seen to leave it (rim, board or net), then the path as seen.
function trace(f, { path, hoop }, pts) {
  const late = pts.at(-1).late, when = pts.find((p) => p.late)?.u ?? Infinity, V = (u) => (u > when ? u + late : u), line = [];
  const seen = path.filter((p) => p.u > f.top && p.u > 0.4), off = (p) => { const q = f.at(p.u > when ? p.u - late : p.u); return Math.hypot(q.x - p.x, q.y - p.y); };
  let k = seen.findIndex((p, j) => off(p) > hoop.r / 3 && off(seen[j + 1] ?? p) > hoop.r / 3);
  const hit = seen.length && k !== 0 ? seen[k < 0 ? seen.length - 1 : k - 1].u : Math.min(V(f.rim), Math.max(pts.at(-1).u + late, V(f.rim) - 0.05));
  if (k <= 0) k = seen.length;
  for (let u = -0.01; V(u) < hit; u += 0.006) { const p = f.at(u); line.push({ u: V(u), x: p.x, y: p.y, w: p.w }); }
  const w = line.at(-1).w, rest = []; for (const p of seen.slice(k)) { if (p.y > hoop.y + hoop.r * 3.6) break; rest.push(p); }
  rest.forEach((p, j) => { const a = rest[j - 1] ?? p, b = rest[j + 1] ?? p; line.push({ u: p.u, x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4, w, after: true }); });
  const top = f.at(f.top);
  return { line, hit, end: line.at(-1).u, top: { u: V(f.top), x: top.x, y: top.y } };
}

// ---------- drawing ----------
// Paints a flight as it is u seconds after release. k: canvas pixels per video pixel.
export function paintFlight(canvas, source, flight, u, k, result) {
  const g = canvas.getContext('2d'), s = Math.max(canvas.width, canvas.height) / 1280, { hoop, hit, line } = flight, pts = line.filter((p) => p.u <= u), made = result === 'make';
  if (pts.length < 2) return;
  const swish = made && u > hit ? Math.max(0, 1 - (u - hit) / 0.5) : 0, n = pts.length;
  const ring = (x, y, t, life, r0, r1, color, flat = 1) => { const a = t / life; if (a <= 0 || a >= 1) return;
    const r = (r0 + (r1 - r0) * (1 - (1 - a) ** 2)) * s; g.save(); g.globalAlpha = (1 - a) ** 1.5; g.strokeStyle = g.shadowColor = color; g.shadowBlur = 18 * s; g.lineWidth = (7 * (1 - a) + 1) * s; g.beginPath(); g.ellipse(x * k, y * k, r, r * flat, 0, 0, 7); g.stroke(); g.restore(); };
  // a ribbon, widest and brightest at the ball, thinning towards the hand
  const wide = (i) => (pts[i].after ? 5 : 11 + 8 * Math.exp(-(u - pts[i].u) * 5)) * Math.min(1, 0.35 + i / 15) * s;
  const shape = (grow) => { const a = [], b = [];
    for (let i = 0; i < n; i++) { const p = pts[Math.max(0, i - 2)], q = pts[Math.min(n - 1, i + 2)], dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy) || 1, r = wide(i) * grow / 2; a.push([pts[i].x * k - dy / l * r, pts[i].y * k + dx / l * r]); b.unshift([pts[i].x * k + dy / l * r, pts[i].y * k - dx / l * r]); }
    const path = new Path2D(); [...a, ...b].forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y))); path.closePath(); return path; };
  const xs = pts.map((p) => p.x * k), from = xs[0], to = xs.reduce((a, x) => (Math.abs(x - from) > Math.abs(a - from) ? x : a), from + 1), shade = (a, b) => { const c = g.createLinearGradient(from, 0, to, 0); c.addColorStop(0, a); c.addColorStop(1, b); return c; };
  g.save(); g.shadowColor = '#00ff6a'; g.shadowBlur = (26 + 22 * swish) * s; g.fillStyle = shade('#00c95399', '#00e860'); g.fill(shape(1.5));
  g.shadowBlur = 12 * s; g.fillStyle = shade('#08d65ccc', '#2dff7c'); g.fill(shape(1)); g.shadowBlur = 0; g.fillStyle = shade('#9dffc200', '#f2fff6'); g.fill(shape(0.36));
  for (let i = 2; i < n; i += 2) { const age = u - pts[i].u; if (age > 0.5 || pts[i].after) continue; // sparks
    for (let j = 0; j < 2; j++) { const a = Math.sin(i * 91.7 + j * 47.3) * 43758.5, b = Math.sin(i * 13.1 + j * 71.9) * 9371.3, c = a - Math.floor(a), e = b - Math.floor(b);
      g.globalAlpha = (1 - age * 2) * 0.9; g.fillStyle = e > 0.5 ? '#eafff1' : '#4dff92'; g.beginPath(); g.arc(pts[i].x * k + (c - 0.5) * 34 * (0.4 + age * 2) * s, pts[i].y * k + ((e - 0.5) * 26 + age * 60) * s, (1.2 + 2.2 * e * (1 - age * 2)) * s, 0, 7); g.fill(); } }
  g.restore();
  ring(line[0].x, line[0].y, u, 0.4, 10, 62, '#3dff86'); ring(line[0].x, line[0].y, u - 0.08, 0.4, 8, 44, '#eafff1');
  if (made) for (const d of [0.02, 0.14]) ring(hoop.x, hoop.y, u - hit - d, 0.55, 24, 110, '#3dff86', 0.42);
  if (source && u < flight.end) { const q = pts.at(-1), r = q.w * k / 2; // the real ball stays on top of its trail
    g.save(); g.beginPath(); g.arc(q.x * k, q.y * k, r, 0, 7); g.clip(); g.drawImage(source, 0, 0, canvas.width, canvas.height); g.restore();
    g.save(); g.strokeStyle = '#c9ffdd'; g.shadowColor = '#00ff6a'; g.shadowBlur = 16 * s; g.lineWidth = 2.5 * s; g.beginPath(); g.arc(q.x * k, q.y * k, r + 1, 0, 7); g.stroke(); g.restore(); }
  if (u > hit + 0.1) {
    g.save(); g.fillStyle = '#fff'; g.beginPath(); g.arc(flight.top.x * k, flight.top.y * k, 7 * s, 0, 7); g.fill();
    if (result) { g.lineWidth = 6 * s; g.strokeStyle = made ? '#dcfb55' : '#ff8654'; g.beginPath(); g.ellipse(hoop.x * k, hoop.y * k, hoop.r * k * 1.2, hoop.r * k * 0.55, 0, 0, 7); g.stroke(); }
    g.restore();
  }
}

// Every flight of a session over one darkened picture. Misses are drawn last, on top.
export function paintAll(canvas, background, list, k) {
  const g = canvas.getContext('2d'), s = Math.max(canvas.width, canvas.height) / 1280;
  if (background) g.drawImage(background, 0, 0, canvas.width, canvas.height);
  g.fillStyle = '#191924a6'; g.fillRect(0, 0, canvas.width, canvas.height); g.lineCap = g.lineJoin = 'round';
  const thin = list.length > 12 ? 0.6 : 1;
  for (const { flight, result } of [...list].sort((a, b) => (a.result ?? 'a').localeCompare(b.result ?? 'a'))) {
    const made = result === 'make', path = new Path2D(); flight.line.filter((p) => !p.after).forEach((p, i) => (i ? path.lineTo(p.x * k, p.y * k) : path.moveTo(p.x * k, p.y * k)));
    g.save(); g.shadowColor = made ? '#00ff6a' : '#ff8654'; g.shadowBlur = (made ? 18 : 5) * s; g.strokeStyle = made ? '#2fe36a' : result ? '#ff8654' : '#d9d0ff'; g.lineWidth = (made ? 8 : 5) * s * thin; g.stroke(path); g.restore();
  }
}
