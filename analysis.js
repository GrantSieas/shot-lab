// Pure maths: pose frames -> shots -> metrics -> statistics. No DOM here.
// A frame is { t: seconds, lm: [{x, y, v}] | null } with x/y in video pixels.

const SIDE = {
  left:  { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 },
};

export const METRICS = {
  side: [
    { key: 'kneeDip',      label: 'Knee angle at deepest dip',  unit: '°', dp: 0, help: '180° is a straight leg. Lower means a deeper dip.' },
    { key: 'elbowSet',     label: 'Elbow angle at set point',   unit: '°', dp: 0, help: 'The most bent position before the arm extends.' },
    { key: 'elbowExt',     label: 'Peak elbow extension',       unit: '°', dp: 0, help: 'Straightest the arm gets around release and just after. 180° is fully straight.' },
    { key: 'armElev',      label: 'Upper-arm lift at release',  unit: '°', dp: 0, help: 'Angle between trunk and upper arm.' },
    { key: 'trunkLean',    label: 'Trunk lean at release',      unit: '°', dp: 1, help: 'Positive is toward the basket.' },
    { key: 'releaseHeight',label: 'Release height',             unit: ' torsos', dp: 2, help: 'Wrist height above where your ankle was at the dip, in torso lengths. Includes jump.' },
    { key: 'releaseAngle', label: 'Ball release angle',         unit: '°', dp: 0, help: 'How steeply the ball leaves your hand, from tracking the ball. 0° is flat, 90° is straight up. Needs a still, level camera side-on to you.' },
    { key: 'entryAngle',   label: 'Entry angle into the hoop',  unit: '°', dp: 0, traced: true, help: 'How steeply the ball comes down at the rim, from tracing its flight. Needs the hoop marked.' },
    { key: 'arcPeak',      label: 'Arc peak above the rim',     unit: ' m', dp: 2, traced: true, help: 'The highest point of the flight.' },
    { key: 'landing',      label: 'Landing past rim centre',    unit: ' cm', dp: 0, traced: true, rough: true, help: 'Positive is long, negative is short. Good to roughly 5 to 10 cm. It is part of the result, so it is left out of form comparisons.' },
    { key: 'dipToRelease', label: 'Dip-to-release time',        unit: ' s', dp: 2, help: 'Shot tempo.' },
    { key: 'legArmGap',    label: 'Leg-to-arm timing gap (rough)', unit: ' ms', dp: 0, rough: true, help: 'Positive means legs lead. Too noisy to judge a single shot, so it is left out of Insights.' },
    { key: 'drift',        label: 'Forward drift of hips',      unit: ' torsos', dp: 2, help: 'From dip to 0.4 s after release. Positive is toward the basket.' },
    { key: 'followHold',   label: 'Follow-through hold',        unit: ' s', dp: 2, help: 'How long your wrist stays above your head after release.' },
  ],
  front: [
    { key: 'elbowFlare',   label: 'Elbow flare at set point',   unit: ' sw', dp: 2, help: 'Elbow position outside (+) or inside (−) the shoulder, in shoulder widths.' },
    { key: 'wristOffset',  label: 'Wrist line at release',      unit: ' sw', dp: 2, help: 'Wrist position outside (+) or inside (−) the shooting shoulder.' },
    { key: 'sideLean',     label: 'Sideways lean at release',   unit: '°', dp: 1, help: 'Positive is toward your shooting side.' },
    { key: 'shoulderTilt', label: 'Shoulder tilt at release',   unit: '°', dp: 1, help: 'Positive means the shooting shoulder is higher.' },
    { key: 'stance',       label: 'Stance width at dip',        unit: ' sw', dp: 2, help: 'Ankle spacing in shoulder widths.' },
    { key: 'sideDrift',    label: 'Sideways drift of hips',     unit: ' sw', dp: 2, help: 'From dip to 0.4 s after release. Positive is toward your shooting side.' },
    { key: 'dipToRelease', label: 'Dip-to-release time',        unit: ' s', dp: 2, help: 'Shot tempo.' },
    { key: 'followHold',   label: 'Follow-through hold',        unit: ' s', dp: 2, help: 'How long your wrist stays above your head after release.' },
  ],
};

export function angle(a, b, c) {
  const u = [a.x - b.x, a.y - b.y], v = [c.x - b.x, c.y - b.y];
  const n = Math.hypot(...u) * Math.hypot(...v);
  if (!n) return NaN;
  return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / n))) * 180 / Math.PI;
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

// Median over about a tenth of a second (3 frames at 30 fps, 5 at 60) to suppress jumps.
const HALF_WINDOW = 0.035;
export function smooth(frames) {
  return frames.map((f, i) => {
    if (!f.lm) return f;
    const near = [f];
    for (const step of [-1, 1]) {
      for (let k = i + step; frames[k] && Math.abs(frames[k].t - f.t) <= HALF_WINDOW; k += step) if (frames[k].lm) near.push(frames[k]);
    }
    if (near.length < 3) return f;
    return { t: f.t, lm: f.lm.map((p, j) => ({
      x: median(near.map((g) => g.lm[j].x)), y: median(near.map((g) => g.lm[j].y)), v: p.v })) };
  });
}

// From a quick low-rate pass, the stretches of video worth analysing in full:
// wherever the shooting wrist comes up near head height, plus padding.
export function activeWindows(coarse, hand, end, pad = 1.4) {
  const j = SIDE[hand], out = [];
  for (const { t, lm } of coarse) {
    if (!lm) continue;
    const torso = Math.abs(lm[j.hip].y - lm[j.shoulder].y);
    if (lm[j.wrist].y > lm[0].y + 0.25 * torso) continue;
    const a = Math.max(0, t - pad), b = Math.min(end, t + pad), last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = b; else out.push([a, b]);
  }
  return out;
}

// Blank out everything not continuous with frame `i`. An edit join or a tracking
// jump shows as the torso suddenly moving or changing size, or as a gap in time.
export function continuousAround(frames, i) {
  const torso = (f) => ({
    x: (f.lm[23].x + f.lm[24].x) / 2, y: (f.lm[23].y + f.lm[24].y) / 2,
    size: Math.hypot((f.lm[11].x + f.lm[12].x - f.lm[23].x - f.lm[24].x) / 2,
      (f.lm[11].y + f.lm[12].y - f.lm[23].y - f.lm[24].y) / 2),
  });
  const jumped = (a, b) => {
    const p = torso(a), q = torso(b);
    return Math.hypot(p.x - q.x, p.y - q.y) > 0.6 * q.size
      || Math.max(p.size, q.size) > 1.35 * Math.min(p.size, q.size);
  };
  const edge = (step) => {
    let last = i;
    for (let k = i + step; k >= 0 && k < frames.length; k += step) {
      if (!frames[k].lm) continue;
      if (Math.abs(frames[k].t - frames[last].t) > 0.3 || jumped(frames[k], frames[last])) break;
      last = k;
    }
    return last;
  };
  const lo = edge(-1), hi = edge(1);
  return frames.map((f, k) => (k < lo || k > hi ? { t: f.t, lm: null } : f));
}

function range(frames, t0, t1) {
  const out = [];
  frames.forEach((f, i) => { if (f.lm && f.t >= t0 - 1e-6 && f.t <= t1 + 1e-6) out.push(i); });
  return out;
}
function argBest(idx, value, better) {
  let best = null, bv = NaN;
  for (const i of idx) {
    const v = value(i);
    if (Number.isFinite(v) && (best === null || better(v, bv))) { best = i; bv = v; }
  }
  return best;
}
const argMin = (idx, f) => argBest(idx, f, (a, b) => a < b);
const argMax = (idx, f) => argBest(idx, f, (a, b) => a > b);

const RELEASE_SHORT_OF_PEAK = 35; // degrees, calibrated on a few side-view shots

// A shot is an episode where the shooting wrist rises above the nose and the elbow extends.
export function findShots(frames, hand) {
  const j = SIDE[hand];
  const up = range(frames, -Infinity, Infinity).filter((i) => {
    const l = frames[i].lm;
    return l[j.wrist].y < l[0].y && l[j.wrist].v > 0.3;
  });
  const episodes = [];
  for (const i of up) {
    const last = episodes[episodes.length - 1];
    if (last && frames[i].t - frames[last[1]].t <= 0.25) last[1] = i;
    else episodes.push([i, i]);
  }
  const elbow = (i) => angle(frames[i].lm[j.shoulder], frames[i].lm[j.elbow], frames[i].lm[j.wrist]);
  const shots = [];
  for (const [a, b] of episodes) {
    const t0 = frames[a].t, t1 = frames[b].t;
    if (t1 - t0 < 0.1) continue;
    const peak = argMax(range(frames, t0, t1), elbow);
    if (peak === null || elbow(peak) < 130) continue;
    const same = continuousAround(frames, peak);
    const before = range(same, t0 - 0.6, frames[peak].t)
      .filter((i) => frames[i].lm[j.wrist].y < frames[i].lm[j.shoulder].y);
    const set = argMin(before, elbow) ?? a;
    // The ball tends to leave the hand before the arm is fully straight.
    const release = range(frames, frames[set].t, frames[peak].t)
      .find((i) => elbow(i) >= elbow(peak) - RELEASE_SHORT_OF_PEAK) ?? peak;
    shots.push({ release, start: a, end: b });
  }
  return shots;
}

// Recomputable from any release frame, so the user can correct the estimate.
export function measure(frames, release, hand, view) {
  const j = SIDE[hand], other = SIDE[hand === 'left' ? 'right' : 'left'];
  if (!frames[release] || !frames[release].lm) return null;
  frames = continuousAround(frames, release);
  const tr = frames[release].t;
  const r = frames[release].lm;
  const at = (i) => frames[i].lm;
  const elbow = (i) => angle(at(i)[j.shoulder], at(i)[j.elbow], at(i)[j.wrist]);

  const pre = range(frames, tr - 1.0, tr); // long enough for a slow dip, short enough to skip the walk-in
  const leg = j; // shooting-side leg: it faces the camera in a shooting-side view
  const knee = (i) => angle(at(i)[leg.hip], at(i)[leg.knee], at(i)[leg.ankle]);
  const dip = argMin(pre, knee) ?? release;
  const setRange = range(frames, tr - 1.0, tr).filter((i) => at(i)[j.wrist].y < at(i)[j.shoulder].y);
  const set = argMin(setRange, elbow) ?? release;
  const later = range(frames, tr, tr + 0.4);
  const post = later.length ? later[later.length - 1] : release;

  // Follow-through: unknown if the clip ends while the arm is still up.
  let last = release, dropped = false;
  for (let i = release; i < frames.length; i++) {
    if (!at(i)) continue;
    if (at(i)[j.wrist].y < at(i)[0].y) last = i;
    else if (frames[i].t - frames[last].t > 0.15) { dropped = true; break; }
  }

  const shMid = (i) => mid(at(i)[11], at(i)[12]);
  const hipMid = (i) => mid(at(i)[23], at(i)[24]);
  const torso = median(pre.map((i) => Math.hypot(shMid(i).x - hipMid(i).x, shMid(i).y - hipMid(i).y)));
  const m = {
    dipToRelease: tr - frames[dip].t,
    followHold: dropped ? frames[last].t - tr : NaN,
  };
  const lean = () => {
    const s = mid(r[11], r[12]), p = mid(r[23], r[24]);
    return Math.atan2(s.x - p.x, p.y - s.y) * 180 / Math.PI;
  };

  if (view === 'side') {
    // Facing direction from the nose relative to the ears.
    const dir = Math.sign(median(pre.map((i) => at(i)[0].x - mid(at(i)[7], at(i)[8]).x))) || 1;
    m.kneeDip = knee(dip);
    m.elbowSet = elbow(set);
    const ext = argMax(range(frames, tr, tr + 0.3), elbow);
    m.elbowExt = ext === null ? NaN : elbow(ext);
    m.armElev = angle(r[j.hip], r[j.shoulder], r[j.elbow]);
    m.trunkLean = lean() * dir;
    m.releaseHeight = (at(dip)[leg.ankle].y - r[j.wrist].y) / torso;
    m.drift = (hipMid(post).x - hipMid(dip).x) * dir / torso;
    // Moment each joint is halfway through extending, interpolated between frames.
    // Still noisy: repeats of one identical shot varied by about 100 ms at 30 fps.
    const halfway = (f, from) => {
      const idx = range(frames, frames[from].t, tr + 0.3), top = argMax(idx, f);
      if (top === null) return NaN;
      const goal = (f(from) + f(top)) / 2;
      for (let n = idx.length - 1; n > 0; n--) { // last upward crossing before the top
        const a = idx[n - 1], b = idx[n];
        if (b <= top && f(a) < goal && f(b) >= goal) {
          return frames[a].t + (goal - f(a)) / (f(b) - f(a)) * (frames[b].t - frames[a].t);
        }
      }
      return NaN;
    };
    m.legArmGap = (halfway(elbow, set) - halfway(knee, dip)) * 1000;
  } else {
    const d = at(set);
    const sw = median(pre.map((i) => Math.abs(at(i)[11].x - at(i)[12].x)));
    const out = Math.sign(r[j.shoulder].x - r[other.shoulder].x) || 1; // toward shooting side
    m.elbowFlare = (d[j.elbow].x - d[j.shoulder].x) * out / sw;
    m.wristOffset = (r[j.wrist].x - r[j.shoulder].x) * out / sw;
    m.sideLean = lean() * out;
    m.shoulderTilt = Math.atan2(r[other.shoulder].y - r[j.shoulder].y,
      Math.abs(r[j.shoulder].x - r[other.shoulder].x)) * 180 / Math.PI;
    m.stance = Math.abs(at(dip)[27].x - at(dip)[28].x) / sw;
    m.sideDrift = (hipMid(post).x - hipMid(dip).x) * out / sw;
  }

  // Share of frames in the shot where the joints we rely on were seen clearly.
  // Arm and legs are judged apart: feet out of the picture must not condemn a clear arm.
  const win = range(frames, tr - 0.7, tr);
  const share = (...need) => win.length ? win.filter((i) => need.every((k) => at(i)[k].v > 0.5)).length / win.length : 0;
  const arm = share(j.shoulder, j.elbow, j.wrist), legs = share(leg.hip, leg.knee, leg.ankle);
  const problem = arm < 0.7 && share(other.shoulder, other.elbow, other.wrist) > arm + 0.4 ? 'side' : arm < 0.7 ? 'arm' : legs < 0.7 ? 'legs' : null;
  // The tracker guesses joints it cannot see. Never report a measure built on guesses.
  const blank = (keys) => { for (const k of keys) if (k in m) m[k] = NaN; };
  if (legs < 0.5) blank(['kneeDip', 'releaseHeight', 'dipToRelease', 'legArmGap', 'drift', 'sideDrift', 'stance']);
  if (arm < 0.5) blank(['elbowSet', 'elbowExt', 'armElev', 'releaseHeight', 'dipToRelease', 'legArmGap', 'followHold', 'elbowFlare', 'wristOffset']);

  // If the deepest point is the first usable frame, or the release itself, the real
  // dip was not captured. Leave what depends on it blank instead of guessing.
  if (dip === pre[0] || dip === release) {
    for (const k of ['kneeDip', 'dipToRelease', 'legArmGap', 'drift', 'sideDrift', 'stance']) if (k in m) m[k] = NaN;
  }

  for (const k of Object.keys(m)) m[k] = Number.isFinite(m[k]) ? Math.round(m[k] * 1000) / 1000 : null;
  return { metrics: m, quality: Math.min(arm, legs), problem, phases: { dip, set, release } };
}

// Before a live shot: is the whole player in the picture, with room for the raised arm?
export function framing(lm, width, height, hand) {
  if (!lm) return { state: 'nobody', do: 'Step in', why: 'I cannot see you. Come closer or into view.', edge: '', arrow: '' };
  const j = SIDE[hand], ankle = lm[j.ankle], clear = (k) => lm[k].v > 0.5 && lm[k].y < height;
  const tall = Math.max(1, ankle.y - lm[0].y), above = lm[0].y - 0.3 * tall, below = height - ankle.y;
  const xs = [0, j.shoulder, j.hip].map((k) => lm[k].x), reach = 0.12 * tall;
  const feet = clear(j.knee) && clear(j.ankle), head = above >= 0, size = tall >= 0.22 * height;
  const left = Math.min(...xs) < reach, right = Math.max(...xs) > width - reach, checks = { head, feet, size, sides: !left && !right };
  const say = (state, what, why, edge, arrow) => ({ state, do: what, why, edge, arrow, checks });
  if (!feet && ankle.y < height && lm[j.knee].y < height) return say('feet', 'Show feet', 'Something is hiding your legs or feet.', '', '');
  if (!feet) return head && above > 0.1 * tall ? say('feet', 'Tilt down', 'Feet are cut off.', 'bottom', 'down') : say('feet', 'Step back', head ? 'Feet are cut off.' : 'Head room and feet are cut off.', 'bottom', 'back');
  if (!size) return say('far', 'Closer', 'You look too small.', '', 'in');
  if (!head) return below > 0.1 * tall ? say('headroom', 'Tilt up', 'More space is needed above you.', 'top', 'up') : say('headroom', 'Step back', 'More space is needed above you.', 'top', 'back');
  if (left || right) return left && right ? say('side', 'Step back', 'You fill the picture.', '', 'back') : say('side', left ? 'Turn left' : 'Turn right', 'You are at the edge of the picture.', left ? 'left' : 'right', left ? 'left' : 'right');
  return say('ok', '', '', '', '');
}

// ---------- ball flight ----------

const BALL_METRES = 0.24, LEFT_HAND = 1.25; // ball widths from wrist to ball centre as it leaves the fingers

// Least squares: x is a straight line in time, y a parabola.
function parabola(pts) {
  const t0 = mean(pts.map((p) => p.t)), S = [0, 0, 0, 0, 0], Y = [0, 0, 0], X = [0, 0];
  for (const p of pts) {
    const u = p.t - t0;
    for (let k = 0; k < 5; k++) S[k] += u ** k;
    for (let k = 0; k < 3; k++) Y[k] += p.y * u ** k;
    X[0] += p.x; X[1] += p.x * u;
  }
  const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const M = [[S[0], S[1], S[2]], [S[1], S[2], S[3]], [S[2], S[3], S[4]]], D = det(...M);
  if (!(Math.abs(D) > 1e-18)) return null;
  const [c, b, a] = [0, 1, 2].map((k) => det(...M.map((row, i) => row.map((v, j) => (j === k ? Y[i] : v)))) / D);
  const vx = X[1] / S[2], x0 = X[0] / S[0];
  return { a, at: (t) => ({ x: x0 + vx * (t - t0), y: c + b * (t - t0) + a * (t - t0) ** 2 }), slope: (t) => ({ x: vx, y: b + 2 * a * (t - t0) }) };
}

// samples: [{ t, hits: [{ x, y, w, p }] }] from just before release onwards, in video pixels.
// Returns the release angle and moment, or null unless the ball clearly flew like a thrown ball.
export function fitFlight(samples, frames, hand) {
  const track = frames.filter((f) => f.lm).map((f) => ({ t: f.t, ...f.lm[SIDE[hand].wrist] }));
  if (track.length < 2) return null;
  const wrist = (t) => {
    const n = track.findIndex((p) => p.t >= t);
    if (n <= 0) return track[n < 0 ? track.length - 1 : 0];
    const a = track[n - 1], b = track[n], k = (t - a.t) / (b.t - a.t);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  };
  const away = (p, t) => Math.hypot(p.x - wrist(t).x, p.y - wrist(t).y);
  const free = samples.map(({ t, hits }) => hits.map((q) => ({ ...q, t })).filter((q) => q.p >= 0.3 && away(q, t) > LEFT_HAND * q.w));
  const flat = free.flat();
  const inliers = (fit) => free.map((hits) => hits
    .map((q) => ({ q, miss: Math.hypot(q.x - fit.at(q.t).x, q.y - fit.at(q.t).y) / q.w }))
    .filter((r) => r.miss < 0.25).sort((a, b) => a.miss - b.miss)[0]).filter(Boolean);
  let best = null;
  for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) for (let k = j + 1; k < flat.length; k++) {
    if (flat[i].t === flat[j].t || flat[j].t === flat[k].t) continue;
    const fit = parabola([flat[i], flat[j], flat[k]]);
    if (!fit || fit.a <= 0) continue;
    const on = inliers(fit), miss = on.reduce((s, r) => s + r.miss, 0);
    if (!best || on.length > best.on.length || (on.length === best.on.length && miss < best.miss)) best = { on, miss };
  }
  if (!best || best.on.length < 5) return null;
  const pts = best.on.map((r) => r.q), fit = parabola(pts), first = pts[0].t;
  if (!fit || pts[pts.length - 1].t - first < 0.12) return null;
  const width = median(pts.map((q) => q.w));
  const gravity = 2 * fit.a * BALL_METRES / width; // should come out near 9.8 m/s²
  if (gravity < 4 || gravity > 18) return null;
  // Follow the curve back to the moment the ball was a hand's length from the wrist.
  let t = first;
  while (t > first - 0.12 && away(fit.at(t), t) > LEFT_HAND * width) t -= 0.001;
  if (t <= first - 0.12) return null; // did not come from this hand
  const v = fit.slope(t), up = Math.atan2(-v.y, Math.abs(v.x)) * 180 / Math.PI;
  if (up < 20 || up > 85) return null;
  return { angle: Math.round(up * 10) / 10, t, gravity, points: pts.map(({ x, y, w, t: at }) => ({ x, y, w, t: at })) };
}

// ---------- statistics ----------

export const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
export function sd(x) {
  if (x.length < 2) return NaN;
  const m = mean(x);
  return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1));
}
export function hedgesG(a, b) {
  const df = a.length + b.length - 2;
  if (a.length < 2 || b.length < 2) return NaN;
  const sp = Math.sqrt(((a.length - 1) * sd(a) ** 2 + (b.length - 1) * sd(b) ** 2) / df);
  return sp ? (mean(a) - mean(b)) / sp * (1 - 3 / (4 * df - 1)) : NaN;
}
function welchT(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const se = Math.sqrt(sd(a) ** 2 / a.length + sd(b) ** 2 / b.length);
  return se ? (mean(a) - mean(b)) / se : 0;
}
function rng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const MIN_PER_GROUP = 8;
const comparable = (view) => METRICS[view].filter((def) => !def.rough);
const has = (v) => typeof v === 'number' && Number.isFinite(v);

// Makes vs misses on every metric, with max-|t| permutation correction
// (controls the chance of any false alarm across all metrics at once).
export function compare(shots, view, iterations = 4000) {
  const data = shots.filter((s) => s.view === view && (s.result === 'make' || s.result === 'miss'));
  const rows = comparable(view).map((def) => {
    const pts = data.filter((s) => has(s.metrics[def.key]));
    const makes = pts.filter((s) => s.result === 'make').map((s) => s.metrics[def.key]);
    const misses = pts.filter((s) => s.result === 'miss').map((s) => s.metrics[def.key]);
    const testable = makes.length >= MIN_PER_GROUP && misses.length >= MIN_PER_GROUP;
    return { def, makes, misses, testable, g: hedgesG(misses, makes), t: Math.abs(welchT(misses, makes)), p: null };
  });
  const tested = rows.filter((r) => r.testable);
  if (tested.length) {
    const labels = data.map((s) => s.result === 'miss');
    const rand = rng(1), exceed = tested.map(() => 0);
    for (let it = 0; it < iterations; it++) {
      for (let i = labels.length - 1; i > 0; i--) {
        const k = Math.floor(rand() * (i + 1));
        [labels[i], labels[k]] = [labels[k], labels[i]];
      }
      let max = 0;
      for (const r of tested) {
        const a = [], b = [];
        data.forEach((s, i) => { const v = s.metrics[r.def.key]; if (has(v)) (labels[i] ? a : b).push(v); });
        max = Math.max(max, Math.abs(welchT(a, b)));
      }
      tested.forEach((r, i) => { if (max >= r.t - 1e-12) exceed[i]++; });
    }
    tested.forEach((r, i) => { r.p = (exceed[i] + 1) / (iterations + 1); });
  }
  for (const r of rows) {
    r.verdict = !r.testable ? 'need' : r.p < 0.05 ? 'differs' : Math.abs(r.g) >= 0.5 ? 'possible' : 'none';
  }
  return rows;
}

// For each shot: which metrics sit more than 2 SD from your makes?
// Makes are compared against the *other* makes, giving a base rate for misses.
export function unusual(shots, view) {
  const data = shots.filter((s) => s.view === view && (s.result === 'make' || s.result === 'miss'));
  const makes = data.filter((s) => s.result === 'make');
  if (makes.length < MIN_PER_GROUP) return null;
  return data.map((s) => {
    const flags = [];
    for (const def of comparable(view)) {
      const v = s.metrics[def.key];
      if (!has(v)) continue;
      const ref = makes.filter((o) => o !== s).map((o) => o.metrics[def.key]).filter(has);
      const spread = sd(ref);
      if (ref.length < MIN_PER_GROUP - 1 || !spread) continue;
      const z = (v - mean(ref)) / spread;
      if (Math.abs(z) > 2) flags.push({ def, z });
    }
    return { shot: s, flags };
  });
}

// Wilson 95% interval for a make percentage.
export function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// Smallest standardised difference with ~80% power (one metric, before correction).
export const detectableD = (n1, n2) => 2.8 * Math.sqrt(1 / n1 + 1 / n2);

// ---------- court areas and conditions ----------

export const MIN_AREA = 10; // attempts before an area is judged
const share = (list) => { // make rate nudged toward 50% so tiny samples never look certain
  const n = list.length, k = list.filter((s) => s.result === 'make').length, p = (k + 1) / (n + 2);
  return { n, k, p, v: p * (1 - p) / (n + 2) };
};
// Two-sided normal critical value for a tail area (bisection on a standard approximation).
function critical(alpha) {
  const tail = (z) => { // P(|Z| > z), Abramowitz & Stegun 7.1.26
    const x = z / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
    return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  };
  let lo = 0, hi = 6;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (tail(m) > alpha) lo = m; else hi = m; }
  return hi;
}

// Points per shot by area. "strong" or "weak" only when an area differs from all your
// other field-goal areas by more than chance would explain, allowing for several areas
// (0.025 rather than 0.05, because in simulations small areas were flagged too often).
// value(area) is 1, 2 or 3 points. Free throws are listed but not ranked.
export function areaStats(shots, value) {
  const groups = new Map();
  for (const s of shots) if (s.zone) groups.set(s.zone, [...(groups.get(s.zone) ?? []), s]);
  const rows = [...groups].map(([zone, list]) => {
    const { n, k, p, v } = share(list), points = value(zone);
    return { zone, shots: list, n, made: k, rate: k / n, points, pps: points * k / n, range: wilson(k, n), m: points * p, v: points ** 2 * v, verdict: n < MIN_AREA ? 'need' : 'even' };
  });
  const field = rows.filter((r) => r.points > 1), ranked = field.filter((r) => r.n >= MIN_AREA);
  const z = critical(0.025 / Math.max(1, ranked.length));
  for (const r of ranked) {
    const rest = field.filter((o) => o !== r), n = rest.reduce((a, o) => a + o.n, 0);
    if (n < MIN_AREA) { r.verdict = 'alone'; continue; }
    const m = rest.reduce((a, o) => a + o.m * o.n, 0) / n, v = rest.reduce((a, o) => a + o.v * (o.n / n) ** 2, 0);
    const score = (r.m - m) / Math.sqrt(r.v + v);
    r.verdict = score > z ? 'strong' : score < -z ? 'weak' : 'even';
  }
  return rows;
}

// Make-rate change between two conditions, compared only within the same shot type,
// so "tired" is not blamed for shots that were simply further out.
export function conditionEffect(shots, isA, isB, alpha = 0.05) {
  let top = 0, bottom = 0, spread = 0, a = 0, b = 0;
  for (const type of new Set(shots.map((s) => s.type))) {
    const A = share(shots.filter((s) => s.type === type && isA(s))), B = share(shots.filter((s) => s.type === type && isB(s)));
    if (!A.n || !B.n) continue;
    const n = A.n + B.n, w = A.n * B.n / n, p = (A.k + B.k) / n;
    // Spread if the condition made no difference (Mantel-Haenszel test).
    top += w * (A.k / A.n - B.k / B.n); spread += w * p * (1 - p) * n / (n - 1); bottom += w; a += A.n; b += B.n;
  }
  if (a < MIN_AREA || b < MIN_AREA) return null;
  const change = top / bottom;
  return { change, a, b, clear: spread > 0 && Math.abs(top) / Math.sqrt(spread) > critical(alpha) };
}

// Do misses pile up in one direction more than an even split would?
export function missPattern(shots) {
  const misses = shots.filter((s) => s.result === 'miss' && s.missDir), n = misses.length;
  if (n < MIN_AREA) return null;
  const counts = ['short', 'long', 'left', 'right'].map((dir) => ({ dir, k: misses.filter((s) => s.missDir === dir).length })).sort((x, y) => y.k - x.k);
  const [{ dir, k }] = counts;
  // Exact chance of k or more in one given direction, times four because any could stand out.
  let term = 0.75 ** n, tail = 0;
  for (let i = 0; i <= n; i++) { if (i >= k) tail += term; term *= (n - i) / (i + 1) / 3; }
  return { n, dir, k, clear: tail * 4 < 0.05 };
}
