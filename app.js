import { METRICS, smooth, activeWindows, findShots, measure, compare, unusual, wilson, mean, sd,
  detectableD, angle, fitFlight, framing, MIN_PER_GROUP,
  MIN_AREA, areaStats, conditionEffect, missPattern } from './analysis.js';
import { AREAS, area, courtSvg } from './court.js';
import { startLive } from './live.js';
import { EYE } from './rim.js';
import { followBall, watchRim, workOut, paintFlight, paintAll } from './flight.js';
import { formAdvice, SOURCES, TYPICAL } from './evidence.js';
import { readShot, readSession, landed, arc, seen, moment } from './words.js';
import { pack, unpack, countShots } from './backup.js';

const $ = (id) => document.getElementById(id);

// Tiny DOM helper. Strings become text nodes, never markup.
function h(tag, attrs = {}, ...kids) {
  const svg = ['svg', 'circle', 'polyline', 'ellipse', 'line', 'rect', 'text', 'title', 'path', 'g'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((c) => c != null && c !== false));
  return el;
}

const TYPE = { ft: 'Free throw', mid: 'Two-pointer', three: 'Three' };
const AREA_NAMES = Object.fromEntries(AREAS.map((a) => [a.id, a.label]));
const icon = (d) => h('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, h('path', { d }));
const MARK = { make: 'M5 12.5l4.5 4.5L19 7', miss: 'M6 6l12 12M18 6L6 18' };
const fmt = (def, v) => v == null || !Number.isFinite(v) ? '–' : v.toFixed(def.dp) + def.unit;

// ---------- storage: private per-person database, else this browser ----------
const store = { shots: [], logs: [], focus: null, save: null, remove: null };
// Saved documents are filmed shots, quick logs (many shots each) and the thing you are working on.
let raw = [], pending = {}, pendingKey = null;
function take(docs) {
  raw = docs;
  const all = [...new Map([...docs, ...Object.values(pending)].map((d) => [d.id, d])).values()]; // unsent taps win
  store.focus = all.find((d) => d.kind === 'focus') ?? null;
  store.logs = all.filter((d) => d.kind === 'log' && d.entries.length);
  store.shots = [...all.filter((d) => !d.kind).map((s) => (s.zone || s.type !== 'ft' ? s : { ...s, zone: 'ft' })), ...store.logs.flatMap(unpackLog)];
}

// One quick-log entry is a shot, or a set when it has n attempts and m makes.
function unpackLog(log) {
  return log.entries.flatMap((e, i) => Array.from({ length: e.n ?? 1 }, (_, k) => ({
    id: `${log.id}:${i}:${k}`, quick: true, set: e.n != null, session: log.session, order: e.t + k / 1000, clip: 'Quick log', view: '', hand: e.h,
    type: area(e.z).type, zone: e.z, fatigue: e.f, pressure: e.p, result: (e.n == null ? e.r : k < e.m) ? 'make' : 'miss', missDir: e.d ?? '', metrics: {} })));
}

// Taps are kept on this device first, then sent. Signal at a court can be poor.
function keepPending() {
  try { if (pendingKey) localStorage.setItem(pendingKey, JSON.stringify(pending)); } catch { /* still held in memory */ }
}
let sending = false, retry = null;
async function sendPending() {
  if (sending) return;
  sending = true; clearTimeout(retry);
  try {
    await ready;
    for (let ids; (ids = Object.keys(pending)).length;) {
      const doc = pending[ids[0]];
      await Promise.race([store.save(doc), wait(10000).then(() => { throw new Error('timed out'); })]);
      if (pending[doc.id] === doc) delete pending[doc.id]; // otherwise another tap came in meanwhile
      raw = [...raw.filter((d) => d.id !== doc.id), doc];
      keepPending();
    }
    logStatus('Saved.');
  } catch {
    logStatus('Not synced yet. Your shots are kept on this device and will be sent when the connection returns.');
    retry = setTimeout(sendPending, 15000);
  }
  sending = false;
}
window.addEventListener('online', sendPending);
const LOCAL_KEY = 'shotlab.shots';

function useLocal(note) {
  let docs = [];
  try { docs = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]'); } catch { /* start empty */ }
  const change = (next) => {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(next)); }
    catch { throw new Error('This browser is blocking storage.'); }
    docs = next; take(docs); refresh();
  };
  take(docs);
  store.save = async (s) => { change([...docs.filter((x) => x.id !== s.id), s]); navigator.storage?.persist?.().catch(() => {}); }; // asks the browser not to clear them
  store.saveAll = async (list) => change([...docs, ...list]);
  store.remove = async (id) => change(docs.filter((x) => x.id !== id));
  $('storeStatus').textContent = note;
  refresh();
}

const ready = (async () => {
  await null; // let the rest of this module initialise first
  try {
    const db = window.claude && await window.claude.use('db');
    const user = window.claude && await window.claude.use('user');
    const uid = user && await user.id();
    if (!db || !uid) throw new Error('no db');
    const col = db.collection('data/users/' + uid);
    pendingKey = 'shotlab.pending.' + uid;
    try { pending = { ...JSON.parse(localStorage.getItem(pendingKey) || '{}'), ...pending }; } catch { /* nothing waiting */ }
    if (Object.keys(pending).length) { take(raw); setTimeout(sendPending); }
    store.save = (s) => col.doc(s.id).set(s);
    store.saveAll = async (list) => { for (const s of list) await col.doc(s.id).set(s); };
    store.remove = (id) => col.doc(id).delete();
    col.onSnapshot((snap) => {
      take(snap.docs.map((d) => d.data()));
      $('storeStatus').textContent = 'Shots are saved privately to your account and follow you across devices.';
      refresh();
    }, () => { $('storeStatus').textContent = 'Could not load your saved shots. Check your connection and reload.'; });
  } catch {
    useLocal('Your shots are saved in this browser only. Back them up in the Shots tab.');
  }
})();

// ---------- pose and ball models ----------
const lib = (p) => new URL('./vendor/' + p, import.meta.url).href;
const wasm = () => ({ wasmLoaderPath: lib('vision_wasm_internal.js'), wasmBinaryPath: lib('vision_wasm_internal.wasm') });
const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
let landmarkerPromise = null, ballPromise = null;
let stamp = 0;

function loadModel() {
  landmarkerPromise ??= (async () => {
    const probe = document.createElement('canvas');
    if (!probe.getContext('webgl2') && !probe.getContext('webgl')) throw new Error('This browser has WebGL graphics turned off, which body tracking needs. On an iPhone, Lockdown Mode does this.');
    // The pose library tries to send usage logs to Google. Refuse them.
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => String(input?.url ?? input).includes('odml.pa.googleapis.com')
      ? Promise.reject(new Error('usage logging disabled')) : realFetch(input, init);
    const { PoseLandmarker } = await import('./vendor/vision_bundle.mjs');
    const { default: encoded } = await import('./vendor/pose_model.js');
    return PoseLandmarker.createFromOptions(wasm(),
      { baseOptions: { modelAssetBuffer: decode(encoded), delegate: 'CPU' }, runningMode: 'VIDEO', numPoses: 1 });
  })();
  landmarkerPromise.catch(() => { landmarkerPromise = null; });
  return landmarkerPromise;
}

// Call after loadModel(), which blocks the library's usage logging.
function loadBallModel() {
  ballPromise ??= (async () => {
    const { ObjectDetector } = await import('./vendor/vision_bundle.mjs');
    const { default: encoded } = await import('./vendor/ball_model.js');
    return ObjectDetector.createFromOptions(wasm(), {
      baseOptions: { modelAssetBuffer: decode(encoded), delegate: 'CPU' }, runningMode: 'IMAGE',
      scoreThreshold: 0.3, maxResults: 4, categoryAllowlist: ['sports ball'] });
  })();
  ballPromise.catch(() => { ballPromise = null; });
  return ballPromise;
}

// ---------- video processing ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function once(el, ok, ms = 8000) {
  return new Promise((resolve, reject) => {
    const done = (fn, arg) => { clearTimeout(timer); el.removeEventListener(ok, good); el.removeEventListener('error', bad); fn(arg); };
    const good = () => done(resolve);
    const bad = () => done(reject, new Error('This browser cannot play that video. For iPhone clips on a laptop, upload from the iPhone instead, or set Settings > Camera > Formats to Most Compatible before filming.'));
    const timer = setTimeout(() => done(reject, new Error('The video stopped responding. On a phone, turn off Low Power Mode and keep this page open.')), ms);
    el.addEventListener(ok, good); el.addEventListener('error', bad);
  });
}
async function openVideo(file) {
  const v = h('video', { muted: true, playsinline: true, preload: 'auto' });
  v.muted = true;
  const meta = once(v, 'loadedmetadata', 20000);
  v.src = URL.createObjectURL(file);
  v.load();
  await meta;
  if (v.duration === Infinity) { // some browsers leave the length out of their own recordings
    v.currentTime = 1e7; await once(v, 'seeked', 20000); v.currentTime = 0; await once(v, 'seeked', 20000);
  }
  const fps = await playAndTime(v);
  if (v.readyState < 2) await once(v, 'loadeddata', 20000);
  return { video: v, fps };
}

// Plays the first moments to wake the decoder (phones need this) and to read the
// real frame rate from the gaps between frames.
async function playAndTime(v) {
  const stamps = [];
  try {
    v.playbackRate = 0.5;
    await v.play();
    if (v.requestVideoFrameCallback) {
      await Promise.race([wait(1500), new Promise((resolve) => {
        const tick = (_, m) => { stamps.push(m.mediaTime); stamps.length < 16 ? v.requestVideoFrameCallback(tick) : resolve(); };
        v.requestVideoFrameCallback(tick);
      })]);
    }
  } catch { /* autoplay refused: seeking usually still works */ }
  v.pause();
  v.playbackRate = 1;
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]).filter((g) => g > 0.002).sort((a, b) => a - b);
  if (gaps.length < 4) return null;
  const rate = 1 / gaps[Math.floor(gaps.length / 4)]; // lower quartile: skipped frames only lengthen gaps
  return [24, 25, 30, 50, 60, 120, 240].find((r) => Math.abs(rate - r) / r < 0.06) ?? Math.round(rate);
}

// Move to time `t` and wait until that frame is really the one on show. Safari can
// fire "seeked" while still displaying the previous frame. Returns the frame's own
// timestamp, or null if the browser could not confirm it.
async function seek(v, t, tolerance = 0.05) {
  if (v.stills) { await v.at(t); return t; } // a live shot: `t` is a frame number
  if (Math.abs(v.currentTime - t) < 1e-4 && v.shown != null) return v.shown;
  let shown = null, handle, stop = false;
  const confirmed = v.requestVideoFrameCallback && new Promise((resolve) => {
    const tick = (_, m) => {
      if (stop) return;
      if (Math.abs(m.mediaTime - t) <= tolerance) { shown = m.mediaTime; resolve(); }
      else handle = v.requestVideoFrameCallback(tick);
    };
    handle = v.requestVideoFrameCallback(tick);
  });
  const done = once(v, 'seeked');
  v.currentTime = t;
  await done;
  if (confirmed) { await Promise.race([confirmed, wait(250)]); stop = true; if (shown === null) v.cancelVideoFrameCallback(handle); }
  v.shown = shown;
  return shown;
}

// Cards from one file share its video element (phones allow few decoders), so take turns.
function takeTurn(v, job) {
  v.turn = (v.turn ?? Promise.resolve()).then(job, job);
  return v.turn;
}

let cancelled = false;
const MAX_MINUTES = 10, FULL_PASS_UNDER = 6, SCAN_STEP = 0.1;
const work = document.createElement('canvas');

// The tracker can be sure of a joint that is outside the picture. Cap those below "clear".
const seenAs = (p) => Math.min(p.visibility ?? 1, p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1 ? 0.4 : 1);

async function track(video, sourceFps, slow, hand, onProgress) {
  const model = await loadModel();
  const W = video.videoWidth, H = video.videoHeight, duration = video.duration;
  if (!Number.isFinite(duration) || duration < 0.3) throw new Error('That video is too short to analyse.');
  if (duration > MAX_MINUTES * 60) throw new Error(`That video is too long. Trim it to ${MAX_MINUTES} minutes or less.`);
  const fps = Math.min(sourceFps ?? 30, 60 * slow); // 60 real frames per second is plenty
  // Shrinking first keeps 4K clips within a phone's memory, and also settles rotation and HDR.
  const scale = Math.min(1, 1280 / Math.max(W, H));
  work.width = Math.round(W * scale); work.height = Math.round(H * scale);
  const ctx = work.getContext('2d');
  let looked = 0, confirmed = 0, lastPause = performance.now();

  async function look(vt, tolerance) {
    if (cancelled) throw new Error('Cancelled.');
    const shown = await seek(video, vt, tolerance);
    looked++; if (shown !== null) confirmed++;
    ctx.drawImage(video, 0, 0, work.width, work.height);
    stamp += 33;
    const lm = model.detectForVideo(work, stamp).landmarks?.[0];
    if (performance.now() - lastPause > 100) { await wait(0); lastPause = performance.now(); }
    return { shown, lm: lm ? lm.map((p) => ({ x: p.x * W, y: p.y * H, v: seenAs(p) })) : null };
  }

  // Long video: find where the arm goes up first, then analyse only those stretches.
  let windows = [[0, duration]], scan = null;
  if (duration > FULL_PASS_UNDER * slow) {
    scan = [];
    const step = SCAN_STEP * slow, total = Math.floor(duration / step);
    for (let i = 0; i < total; i++) {
      const vt = (i + 0.5) * step;
      scan.push({ t: vt / slow, lm: (await look(vt, 1.5 / fps)).lm });
      onProgress('Finding shots', i / total);
    }
    windows = activeWindows(scan, hand, duration / slow).map(([a, b]) => [a * slow, b * slow]);
  }

  const frames = [], times = [];
  const amount = windows.reduce((s, [a, b]) => s + b - a, 0);
  let before = 0;
  for (const [a, b] of windows) {
    if (scan) { // a blank frame makes the tracker forget where the player was in the last stretch
      ctx.fillRect(0, 0, work.width, work.height);
      stamp += 33;
      model.detectForVideo(work, stamp);
    }
    for (let i = Math.ceil(a * fps); (i + 0.5) / fps < b; i++) {
      const vt = (i + 0.5) / fps; // mid-frame, so each seek lands on a predictable frame
      const { shown, lm } = await look(vt, 1.5 / fps);
      const t = (shown ?? i / fps) / slow;
      onProgress('Measuring', (before + vt - a) / amount);
      if (frames.length && t <= frames[frames.length - 1].t + 1e-4) continue; // same frame twice
      frames.push({ t, lm }); times.push(vt);
    }
    before += b - a;
  }
  const sample = scan ?? frames;
  return {
    frames: smooth(frames), times, fps: Math.round(fps / slow * 10) / 10,
    seen: sample.filter((f) => f.lm).length / Math.max(1, sample.length),
    confirmed: video.requestVideoFrameCallback ? confirmed / Math.max(1, looked) : 0,
  };
}

// Follow the ball for the first third of a second of flight, zoomed in around the
// shooting hand because the ball is only a few pixels wide in the full picture.
const BALL_VIEW = 640, BALL_LOOKS = 14;
const boxes = async (canvas) => (await loadBallModel()).detect(canvas).detections.map(({ boundingBox: b, categories: [c] }) => ({ x: b.originX, y: b.originY, w: b.width, h: b.height, p: c.score }));
async function trackBall(video, { frames, times }, release, hand, onProgress, find = boxes) {
  const lm = frames[release].lm, wrist = lm[hand === 'left' ? 15 : 16], ys = lm.map((p) => p.y);
  const side = (Math.max(...ys) - Math.min(...ys)) * 1.4, left = wrist.x - side / 2, top = wrist.y - side * 0.62, k = side / BALL_VIEW;
  const near = frames.map((_, i) => i).filter((i) => frames[i].t > frames[release].t - 0.1 && frames[i].t < frames[release].t + 0.36);
  const every = Math.ceil(near.length / BALL_LOOKS), picks = near.filter((_, n) => n % every === 0), samples = [];
  work.width = work.height = BALL_VIEW;
  const ctx = work.getContext('2d');
  for (const [n, i] of picks.entries()) {
    if (cancelled) throw new Error('Cancelled.');
    await seek(video, times[i]);
    ctx.fillRect(0, 0, BALL_VIEW, BALL_VIEW);
    ctx.drawImage(video.image ?? video, left, top, side, side, 0, 0, BALL_VIEW, BALL_VIEW);
    samples.push({ t: frames[i].t, hits: (await find(work)).map((b) => ({
      x: left + (b.x + b.w / 2) * k, y: top + (b.y + b.h / 2) * k, w: (b.w + b.h) / 2 * k, p: b.p })) });
    onProgress((n + 1) / picks.length);
    await wait(0);
  }
  return fitFlight(samples, frames, hand);
}

const BONES = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28],[27,31],[28,32]];

function draw(canvas, video, frame, hand, ball, flight, result) {
  const ctx = canvas.getContext('2d');
  const k = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight)); // phones limit total canvas memory
  canvas.width = Math.round(video.videoWidth * k); canvas.height = Math.round(video.videoHeight * k);
  if (video.stills && !video.image) return;
  ctx.drawImage(video.image ?? video, 0, 0, canvas.width, canvas.height);
  if (ball && !flight) {
    ctx.strokeStyle = '#dcfb55'; ctx.lineWidth = Math.max(1.5, canvas.height / 360);
    for (const p of ball.points) { ctx.beginPath(); ctx.arc(p.x * k, p.y * k, p.w * k / 2, 0, 7); ctx.stroke(); }
  }
  if (frame?.lm) skeleton(canvas, frame.lm, k, hand);
  if (flight && frame) paintFlight(canvas, video, flight, frame.t - flight.t0, k, result);
}

function skeleton(canvas, points, k, hand, label = true) {
  const ctx = canvas.getContext('2d');
  const lm = points.map((p) => ({ x: p.x * k, y: p.y * k, v: p.v })), u = Math.max(2, canvas.height / 220);
  ctx.lineWidth = u; ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#dcfb55';
  for (const [a, b] of BONES) {
    ctx.globalAlpha = Math.min(lm[a].v, lm[b].v) > 0.5 ? 0.9 : 0.3;
    ctx.beginPath(); ctx.moveTo(lm[a].x, lm[a].y); ctx.lineTo(lm[b].x, lm[b].y); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const arm = hand === 'left' ? [11, 13, 15] : [12, 14, 16];
  for (const i of [...arm, 23, 24, 25, 26, 27, 28]) { ctx.beginPath(); ctx.arc(lm[i].x, lm[i].y, u * 1.4, 0, 7); ctx.fill(); }
  const elbow = angle(lm[arm[0]], lm[arm[1]], lm[arm[2]]);
  ctx.font = `600 ${u * 8}px system-ui, sans-serif`; ctx.lineWidth = u * 1.5; ctx.strokeStyle = '#000';
  if (!label) return;
  const tag = `${Math.round(elbow)}°`, x = lm[arm[1]].x + u * 4, y = lm[arm[1]].y;
  ctx.strokeText(tag, x, y); ctx.fillText(tag, x, y);
}

// ---------- analyse tab ----------
const SETTINGS = ['view', 'hand', 'zone', 'fatigue', 'pressure'];
$('zone').append(...AREAS.map((a) => h('option', { value: a.id }, a.label)));
function pickCourt() {
  $('pickCourt').replaceChildren(courtSvg(h, { selected: $('zone').value,
    onpick: (id) => { $('zone').value = id; pickCourt(); $('pickCourt').querySelector(`[data-area="${id}"]`).focus({ preventScroll: true }); },
    look: (a) => ({ lines: a.id === 'ft' ? ['FT'] : [], strength: null, name: a.label }) }));
}
$('zone').addEventListener('change', pickCourt);
try {
  const saved = JSON.parse(localStorage.getItem('shotlab.prefs') || '{}');
  for (const k of SETTINGS) if (saved[k]) $(k).value = saved[k];
} catch { /* defaults are fine */ }
pickCourt();
const today = new Date();
$('session').value = new Date(today - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

$('cancel').addEventListener('click', () => { cancelled = true; });
$('files').addEventListener('change', async (e) => {
  const files = [...e.target.files].sort((a, b) => a.lastModified - b.lastModified);
  if (!files.length) return;
  const cfg = Object.fromEntries([...SETTINGS, 'session', 'slow'].map((k) => [k, $(k).value]));
  try { localStorage.setItem('shotlab.prefs', JSON.stringify(Object.fromEntries(SETTINGS.map((k) => [k, cfg[k]])))); } catch { /* optional */ }
  cancelled = false;
  $('files').disabled = true; $('progress').hidden = false; $('message').textContent = '';
  const problems = [], received = [];
  for (const [n, file] of files.entries()) {
    const say = (p, text) => { $('bar').value = p; $('progressText').textContent = (files.length > 1 ? `Clip ${n + 1} of ${files.length}: ` : '') + text; };
    try { const got = await analyse(file, cfg, say, (card) => $('results').append(card)); received.push(got.note); problems.push(...got.problems); if (got.cards?.length && cfg.view === 'side') got.cards[0].before(await hoopPrompt(got, cfg)); }
    catch (err) {
      if (!cancelled) console.error(err);
      problems.push(`${file.name}: ${err.message || 'could not be analysed.'}`);
      if (cancelled) break;
    }
  }
  $('message').replaceChildren(...received, ...problems.map((p) => h('p', { class: 'warn' }, p)));
  $('files').disabled = false; $('files').value = ''; $('progress').hidden = true;
});

// Finds and measures every shot in a video. known(video, data, release) may supply a result.
async function analyse(file, cfg, say, place, known) {
  const problems = [];
  say(0, 'loading the pose model…');
  await loadModel();
  const { video, fps } = await openVideo(file);
  const note = describe(file, video, fps);
  let stage = '', began = 0;
  const data = await track(video, fps, Number(cfg.slow), cfg.hand, (name, p) => {
    const now = performance.now();
    if (name !== stage) { stage = name; began = now; }
    const left = (now - began) / 1000 * (1 - p) / p;
    const eta = now - began > 4000 && p > 0.03 ? (left > 90 ? `, about ${Math.round(left / 60)} min left` : `, about ${Math.max(5, Math.round(left / 5) * 5)} s left`) : '';
    say(p, `${name}, ${Math.round(p * 100)}%${eta}`);
  });
  const found = findShots(data.frames, cfg.hand);
  const { seen } = data;
  if (!found.length) {
    problems.push(seen < 0.5
      ? `${file.name}: could not see a person in most frames. Check lighting and framing.`
      : `${file.name}: no shot detected. Check the shooting hand setting, and that your raised wrist stays in frame.`);
    return { note, problems };
  }
  if (seen < 0.8) problems.push(`${file.name}: you were only visible to the tracker in ${Math.round(seen * 100)}% of frames, so shots may be missing or wrong. Film closer, so you fill at least half the height of the picture.`);
  if (data.confirmed < 0.9) problems.push(`${file.name}: this browser could not confirm that every frame was in step, so check that the skeleton sits on your body before trusting the numbers.`);
  video.cards = found.length;
  const flights = [], cards = [];
  for (const [s, shot] of found.entries()) {
    let ball = null, outcome = null, { release } = shot;
    const follow = (p) => say((s + p) / found.length, `Following the ball, shot ${s + 1} of ${found.length}`), told = known?.(data.frames[release].t);
    if (cfg.view === 'side') {
      try {
        if (told?.hoop) {
          const flight = await readFlight(video, data, release, cfg.hand, told.hoop, follow);
          ball = fitFlight(flight.samples, data.frames, cfg.hand); outcome = flight.verdict; flights.push(flight);
        } else ball = await takeTurn(video, () => trackBall(video, data, release, cfg.hand, follow));
      } catch (err) {
        if (cancelled) throw err;
        console.error(err); // the body measures are still good without the ball
      }
    }
    if (told?.result) outcome = { result: told.result };
    release = settleRelease(data.frames, release, ball);
    const card = await shotCard(file, video, data, release, cfg, s, found.length, ball, outcome);
    if (flights.at(-1)?.t0 === data.frames[shot.release].t) flights.at(-1).card = card;
    cards.push(card); place(card);
  }
  giveFlights(video, data, flights, cfg.front);
  return { note, problems, video, data, cards };
}

// One shot's ball, from the hand to the hoop and after.
async function readFlight(video, data, release, hand, hoop, onProgress) {
  const look = async (t) => { look.at = await seek(video, t); return video; }, check = () => { if (cancelled) throw new Error('Cancelled.'); };
  return takeTurn(video, async () => {
    const got = await followBall({ frames: data.frames, times: data.times, release, hand, hoop, size: [video.videoWidth, video.videoHeight], canvas: work, find: boxes, look, check, onProgress: (p) => onProgress(p * 0.8) });
    const { path, ...verdict } = await watchRim({ t0: got.t0, hoop, until: video.duration - 0.05, canvas: work, look, check });
    onProgress(1);
    return { ...got, hoop, path, verdict };
  });
}
// The camera is the same for every shot in a video, so they are worked out together.
function giveFlights(video, data, tracks, front) {
  const mine = tracks.filter((t) => t.card);
  workOut(mine, video.videoWidth, video.videoHeight, 1 / (data.fps || 30), front ? { lens: 0.7, lensSd: 0.12 } : {}).forEach((f, i) => mine[i].card.shot.setFlight(f));
}

// The arm-based release repeats better from shot to shot, so the ball only
// overrules it when the two clearly disagree.
function settleRelease(frames, release, ball) {
  const gap = (i) => Math.abs(frames[i].t - ball.t);
  if (ball && gap(release) > 0.05) frames.forEach((f, i) => { if (f.lm && gap(i) < gap(release)) release = i; });
  return release;
}

// What this page actually received, since phones may convert a clip when it is picked.
function describe(file, video, fps) {
  const w = video.videoWidth, tall = video.videoHeight, tips = [];
  if (fps && fps < 50) tips.push('Timing is twice as fine at 60 fps. If you filmed at 60, pick the clip from Files instead of Photos.');
  if (Math.max(w, tall) < 1000) tips.push('The resolution is low. If you filmed in 1080p, pick the clip from Files instead of Photos.');
  if (fps >= 100) tips.push('This looks like a Slo-mo clip. Normal video at 60 fps is safer for timing.');
  return h('p', { class: 'muted' }, `${file.name}: received at ${w}×${tall}, ${fps ? `${fps} fps` : 'frame rate unknown, treated as 30 fps'}. ${tips.join(' ')}`);
}

// What went wrong with the tracking, and what to do about it.
function trackingAdvice(problem, hand, view) {
  if (problem === 'legs') return 'Your legs or feet were out of the picture or hidden, so measures that need them may be blank. Arm measures are fine. Move the camera back until your feet show.';
  if (problem === 'side') return `Your ${hand} arm was hidden, but your other arm was clear. ${view === 'side' ? `Turn so your ${hand} side faces the camera, or change` : 'Check'} the Shooting hand setting.`;
  return 'Your shooting arm was hard to see, so arm measures may be blank. Keep your raised hand inside the picture, and try brighter light or a plainer background.';
}

async function shotCard(file, video, data, release, cfg, index, count, ball, outcome) {
  const { frames, times } = data;
  const record = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    session: cfg.session, order: file.lastModified + index, clip: file.name.slice(0, 80),
    view: cfg.view, hand: cfg.hand, type: area(cfg.zone).type, zone: cfg.zone, fatigue: cfg.fatigue, pressure: cfg.pressure,
    fps: data.fps, result: null, missDir: '',
  };
  const canvas = h('canvas');
  // Scrub only around this shot, not through the whole session.
  const nearShot = (i) => frames[i] && Math.abs(frames[i].t - frames[release].t) <= 2;
  let first = release, final = release;
  while (nearShot(first - 1)) first--;
  while (nearShot(final + 1)) final++;
  const slider = h('input', { type: 'range', min: first, max: final, step: 1, 'aria-label': 'Scrub through frames' });
  const metricsBox = h('div', { class: 'scroll' });
  const saveState = h('span', { class: 'muted', role: 'status' });
  let current = release, result = null, busy = false, wanted = null, saved = false, flight = null, playing = false;

  // Coalesce rapid slider movement into one seek at a time.
  async function show(i) {
    wanted = i;
    if (busy) return;
    busy = true;
    while (wanted !== null) {
      const k = wanted; wanted = null; current = k;
      slider.value = k;
      await takeTurn(video, async () => {
        try { await seek(video, times[k]); draw(canvas, video, frames[k], cfg.hand, ball, flight, record.result); } catch { /* keep last frame */ }
      });
    }
    busy = false;
  }

  function update() {
    result = measure(frames, release, cfg.hand, cfg.view);
    if (!result) return;
    if (cfg.view === 'side') result.metrics.releaseAngle = ball?.angle ?? null;
    if (flight) Object.assign(result.metrics, { entryAngle: flight.entry, arcPeak: flight.peak, landing: flight.landing * 100 });
    record.metrics = result.metrics; record.quality = Math.round(result.quality * 100) / 100;
    readout();
    metricsBox.replaceChildren(
      result.problem ? h('p', { class: 'warn' }, trackingAdvice(result.problem, cfg.hand, cfg.view)) : '',
      h('table', {}, h('tbody', {}, METRICS[cfg.view].filter((def) => !def.traced || flight).map((def) => h('tr', {},
        h('td', {}, def.label, h('div', { class: 'muted' }, def.help)),
        h('td', { class: 'num' }, fmt(def, result.metrics[def.key])))))));
  }

  // What happened, in words. The table of numbers sits underneath, closed.
  const readBox = h('div', { class: 'read' });
  function readout() {
    if (!result) return;
    const makes = store.shots.filter((s) => s.result === 'make' && s.view === cfg.view && s.hand === cfg.hand && s.type === record.type && s.id !== record.id);
    const said = result.problem ? { happened: flight ? [landed(flight.landing).say, arc(flight.entry).say] : [], body: '', note: 'Your body was not clear enough on this shot to compare it.' } : readShot({ result: record.result, flight, metrics: result.metrics, view: cfg.view, makes });
    readBox.replaceChildren(...[h('h3', {}, record.result === 'make' ? 'It went in' : record.result === 'miss' ? 'It missed' : 'This shot'), said.happened.length ? h('p', {}, said.happened.join(' ')) : '', said.body ? h('p', {}, said.body) : '', said.note ? h('p', { class: 'muted' }, said.note) : ''].filter(Boolean));
  }
  const jump = (name, key) => h('button', { onclick: () => show(result.phases[key]) }, name);
  const step = (name, d) => h('button', { onclick: () => show(Math.max(first, Math.min(final, current + d))) }, name);
  slider.addEventListener('input', () => show(Number(slider.value)));

  const missRow = h('div', { class: 'dirs', hidden: true }, h('span', {}, 'Where did it miss?'),
    ['short', 'long', 'left', 'right'].map((d) => h('button', { 'data-dir': d, onclick: (e) => {
      pickDir(record.missDir === d ? '' : d);
      dirty();
    } }, d[0].toUpperCase() + d.slice(1))));
  const pickDir = (d) => { record.missDir = d; for (const b of missRow.querySelectorAll('button')) b.classList.toggle('on', b.dataset.dir === d); };
  const mark = (r) => {
    record.result = r;
    resultButtons.forEach((b, i) => b.classList.toggle('on', ['make', 'miss'][i] === r));
    missRow.hidden = r !== 'miss';
    if (r === 'make') pickDir('');
    if (flight && !playing) show(current);
    saveButton.disabled = false; readout();
    dirty(); card.shot.changed?.();
  };
  const resultButtons = ['make', 'miss'].map((r) => h('button', { class: r, onclick: () => mark(r) }, icon(MARK[r]), r === 'make' ? 'Make' : 'Miss'));
  const save = async () => {
    saveButton.disabled = true; saveState.textContent = 'Saving…';
    try { await ready; await store.save({ ...record }); saved = true; keepDraft(session); saveState.textContent = 'Saved.'; saveButton.textContent = 'Update'; }
    catch { saveState.textContent = 'Could not save. Try again.'; saveButton.disabled = false; }
    card.shot.changed?.();
  };
  const saveButton = h('button', { class: 'primary', disabled: true, onclick: save }, 'Save shot');
  // Moving to a new spot mid-video usually means the later shots moved too.
  const setSpot = (id) => { record.zone = id; record.type = area(id).type; spot.value = id; readout(); dirty(); };
  const spot = h('select', { onchange: () => { setSpot(spot.value); for (const later of video.spots.slice(index + 1)) later(spot.value); } },
    AREAS.map((a) => h('option', { value: a.id, selected: a.id === cfg.zone }, a.label)));
  (video.spots ??= [])[index] = (id) => { if (!saved) setSpot(id); };
  function dirty() { if (saved) { saveButton.disabled = false; saveState.textContent = 'Unsaved changes.'; } }

  const explain = h('p', { class: 'muted' }, ball
      ? 'Lime circles show where the ball was followed. Check that they sit on it, and that the release frame is right. If not, scrub to the right frame and set it.'
      : 'The release frame is an estimate from arm extension. If it is wrong, scrub to the right frame and set it.'
        + (cfg.view === 'side' ? ' The ball could not be followed on this shot, so its release angle is blank. Often it leaves the picture too soon: stand nearer the edge furthest from the basket.' : ''));
  const flightBox = h('div', { class: 'flight', hidden: true });
  // Plays the shot with the trail growing behind the ball.
  async function play(rate) {
    if (playing) { playing = false; return; }
    playing = true; flightBox.classList.add('playing');
    try {
      await takeTurn(video, async () => {
        const from = Math.max(0, flight.t0 - 0.7), to = flight.t0 + flight.end + 0.5;
        await seek(video, from); video.shown = null; video.playbackRate = rate;
        await new Promise((resolve, reject) => {
          const limit = setTimeout(resolve, (to - from) / rate * 1000 + 4000), stop = () => { clearTimeout(limit); resolve(); };
          const tick = (_, m) => {
            const k = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            paintFlight(canvas, video, flight, m.mediaTime - flight.t0, k, record.result);
            if (!playing || m.mediaTime >= to || !card.isConnected) stop(); else video.requestVideoFrameCallback(tick);
          };
          video.requestVideoFrameCallback(tick); video.addEventListener('ended', stop, { once: true }); video.play().catch((err) => { clearTimeout(limit); reject(err); });
        });
      });
    } catch (err) { console.error(err); saveState.textContent = 'The replay could not play. Use the slider instead.'; }
    video.pause(); video.playbackRate = 1; video.shown = null;
    const at = flight.t0 + flight.end + 0.2; current = Math.min(final, Math.max(first, frames.findIndex((f) => f.t >= at))); slider.value = current;
    playing = false; flightBox.classList.remove('playing');
  }
  function setFlight(f) {
    flight = f; if (!f) { flightBox.hidden = false; flightBox.replaceChildren(h('p', { class: 'muted' }, 'The flight could not be traced clearly on this shot, so there is no trail.')); return; }
    const cm = Math.round(Math.abs(f.landing) * 100), down = landed(f.landing), tile = (name, value, note) => h('div', {}, h('small', {}, name), h('b', {}, value), h('span', {}, note));
    flightBox.hidden = false;
    flightBox.replaceChildren(h('div', { class: 'tiles' }, tile('Landed', down.short, down.size ? `${down.size}, ${cm} cm` : 'middle of the rim'), tile('Arc', arc(f.entry).short, `came in at ${Math.round(f.entry)}°`)),
      video.requestVideoFrameCallback ? h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => play(1) }, 'Play shot'), h('button', { onclick: () => play(0.35) }, 'Slow replay')) : '');
    explain.textContent = 'The green trail is the traced flight. Check that it sits on the ball, and that the release frame is right. If not, scrub to the right frame and set it.';
    update(); show(Math.max(first, Math.min(final, frames.findIndex((x) => x.t >= f.t0 + f.hit))));
  }

  // The player at one moment of the shot, cropped to the body, for putting two shots side by side.
  async function picture(key) {
    const i = result.phases[key], lm = frames[i]?.lm, full = h('canvas'); if (!lm) return null;
    await takeTurn(video, async () => { await seek(video, times[i]); draw(full, video, null, cfg.hand); if (frames[i].lm) skeleton(full, frames[i].lm, full.width / video.videoWidth, cfg.hand, false); });
    const k = full.width / video.videoWidth, xs = lm.map((p) => p.x * k), ys = lm.map((p) => p.y * k), tall = (Math.max(...ys) - Math.min(...ys)) * 1.3, wide = tall * 0.8;
    const x = (Math.max(...xs) + Math.min(...xs)) / 2 - wide / 2, y = Math.min(...ys) - tall * 0.16, c = h('canvas', { width: 320, height: 400, role: 'img', 'aria-label': `The player at the ${key === 'set' ? 'set point' : key}` });
    const g = c.getContext('2d'); g.fillStyle = '#2c2840'; g.fillRect(0, 0, 320, 400); g.drawImage(full, x, y, wide, tall, 0, 0, 320, 400); return c;
  }

  const card = h('div', { class: 'card shot' },
    h('h3', {}, count > 1 ? `Shot ${index + 1} of ${count}, ${file.name}` : file.name),
    h('div', { class: 'two' }, h('div', {}, canvas, flightBox, readBox, slider,
    h('div', { class: 'row' }, step('Back a frame', -1), step('On a frame', 1), jump('Dip', 'dip'), jump('Set point', 'set'), jump('Release', 'release'),
      h('button', { onclick: () => {
        if (!frames[current].lm) return;
        release = current; update(); dirty();
        saveState.textContent = 'Release updated.';
      } }, 'Set release to this frame')),
    explain), h('div', {},
    h('div', { class: 'tap choice' }, resultButtons),
    missRow,
    h('label', {}, count > 1 ? 'Shot from (later unsaved shots in this video follow)' : 'Shot from', spot),
    h('div', { class: 'row' }, saveButton, h('button', { onclick: () => { if (video.stills) video.stills.fill(null); else if (--video.cards === 0) URL.revokeObjectURL(video.src); card.remove(); card.shot.changed?.(); } }, 'Dismiss'), saveState),
    h('details', {}, h('summary', {}, 'The numbers'), metricsBox))));
  card.shot = { mark, save, outcome, setFlight, start: release, kind: `${cfg.view} ${cfg.hand}`, get record() { return record; }, get busy() { return !result || !!result.problem; }, picture, get flight() { return flight; }, get result() { return record.result; }, get unsaved() { return record.result && !saveButton.disabled; } };
  if (['make', 'miss'].includes(outcome?.result)) mark(outcome.result);
  update();
  await show(release);
  return card;
}

// ---------- live mode ----------
// One session at a time: its shots as they are read, and the recording if there is one.
let live = null, session = null, recentLive = [], tipTimer = 0, tapFor = null;
const panel = $('livePanel'), MAX_RECORDING = 9 * 60 + 55;
const liveSay = (text, stay) => { $('liveStatus').textContent = $('liveTip').textContent = text; clearTimeout(tipTimer); if (text && !stay) tipTimer = setTimeout(() => { $('liveTip').textContent = ''; }, 7000); };

$('liveStart').addEventListener('click', () => goLive());
// Opens the camera for a new session, or for one that was paused.
async function goLive(paused) {
  $('liveStart').disabled = true; liveSay('Asking for the camera…', true);
  // Sound and speech must first be switched on by a tap.
  try { tones ??= new (window.AudioContext ?? window.webkitAudioContext)(); tones.resume(); if (ownVoice) ownVoice.speak(''); } catch { tones = null; }
  let stream = null;
  try {
    if (!navigator.mediaDevices?.getUserMedia || !HTMLVideoElement.prototype.requestVideoFrameCallback) throw new DOMException('', 'NotAllowedError');
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: $('liveCamera').value }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    const video = $('liveVideo'), view = paused?.view ?? $('view').value, hand = paused?.hand ?? $('hand').value; video.srcObject = stream; await video.play();
    $('livePause').hidden = true; panel.hidden = false; document.body.classList.add('live'); flash = null; $('files').disabled = true; $('recap').hidden = true; phase = frameNow = tapFor = null; $('bodyBox').toggleAttribute('hidden', true); drawChecks();
    try { panel.requestFullscreen?.()?.catch(() => {}); } catch { /* the page still covers the window */ }
    for (const id of ['liveValue', 'liveNote', 'liveSpeed']) $(id).textContent = '';
    showSignal(); $('liveStop').hidden = false; $('liveRec').hidden = true; $('liveRec').classList.remove('on'); $('liveRec').lastElementChild.textContent = 'Record'; $('recTime').hidden = true;
    cancelled = false;
    const front = $('liveCamera').value === 'user', before = paused?.size;
    if (!paused) setBoard(front);
    const mine = session = paused ?? { view, hand, shots: [], parts: [], recorded: 0, hoop: null, size: [video.videoWidth, video.videoHeight], cfg: { front, ...Object.fromEntries([...SETTINGS, 'session'].map((k) => [k, $(k).value])), slow: 1 } };
    mine.size = [video.videoWidth, video.videoHeight]; if (before && before.join() !== mine.size.join()) mine.hoop = null;
    let tracker = null, lock = null, body = 0;
    const turned = () => { if (live?.of !== mine || !video.videoWidth || (video.videoWidth === mine.size[0] && video.videoHeight === mine.size[1])) return;
      mine.size = [video.videoWidth, video.videoHeight]; const had = mine.hoop; mine.hoop = null; tracker?.setHoop(null); layout(); if (view === 'side') setMode('aim'); if (had) liveSay('The phone was turned. Mark the hoop again.'); };
    video.addEventListener('resize', turned);
    live = { of: mine, setHoop: (hoop) => tracker?.setHoop(hoop), ringSize: () => body ? body * 0.1 : Math.max(...mine.size) * 0.022, record: () => startRecording(mine, stream),
      async stop() { video.removeEventListener('resize', turned); tracker?.stop(); lock?.release().catch(() => {});
        try { await mine.recorder?.finish(); } finally { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; }
        await tracker?.done(); } };
    layout(); renderCount(); setMode(view === 'side' && !(paused && paused.byHand) ? 'aim' : 'manual');
    navigator.wakeLock?.request('screen').then((l) => { if (live?.of === mine) lock = l; else l.release(); }, () => {});
    const track = stream.getVideoTracks()[0], lostIt = () => { if (live?.of === mine) pauseLive(); };
    track.addEventListener('ended', lostIt); // a call can take the camera while the page stays in view
    track.addEventListener('mute', () => setTimeout(() => { if (track.muted) lostIt(); }, 2500));
    liveSay('Loading the tracker. The first time takes a little while…', true);
    const watch = watchFraming(hand);
    const got = await startLive({ video, hand, withBall: view === 'side', onPhase: (p) => { setPhase(p); $('liveSkeleton').width = 1; }, // clears the last skeleton, which would freeze while a shot is read
      onSkip: (missed) => { tapFor = null; liveSay(missed ? 'I missed part of that shot, so it was not counted. Wait for Shoot before the next one.' : 'That did not look like a full shot, so it was skipped.'); },
      onPose: (lm, W, H, fresh) => { const c = $('liveSkeleton'); c.width = W; c.height = H; if (lm && fresh) skeleton(c, lm, 1, hand); if (lm) body = Math.abs(lm[hand === 'left' ? 27 : 28].y - lm[0].y) * mine.size[0] / W; watch(lm, W, H); },
      onShot: (shot) => liveShot(shot, view, hand), finishShot: finishLiveShot,
      onResult: (shot, { result, clip }) => { if (shot.by === 'you') return; shot.clip = clip; setResult(shot, result); },
      onHoop: (state, hoop) => { if (live?.of !== mine) return; mine.hoop = hoop; drawRing(); panel.classList.toggle('lost', state === 'lost');
        if (state === 'lost') liveSay('I cannot find the hoop. If the phone moved, tap Hoop and mark it again.', true); else if (state === 'moved') liveSay('The phone moved a little, so the ring moved with the hoop.'); else liveSay(''); },
      onError: (err) => { console.error(err); endLive(err.message); } });
    if (live?.of !== mine) { got.stop(); return; } // stopped while loading
    tracker = got; if (mine.hoop) tracker.setHoop(mine.hoop);
    liveSay(''); setPhase('shoot'); $('liveRec').hidden = !window.MediaRecorder;
    if (paused?.recording) $('liveRec').click();
  } catch (err) {
    stream?.getTracks().forEach((t) => t.stop());
    if (err.message === 'stopped') return;
    if (paused) { if (live?.of === paused) { const was = live; live = null; was.stop().catch(() => {}); } showPause(paused, 'The camera did not open. Try again, or finish with the shots you have.'); return; }
    endLive(err.name === 'NotAllowedError' ? 'The camera is not available here. The Claude app blocks it, so open this page in Safari or Chrome instead. If you are already in a browser, allow camera access for this site.'
      : err.name === 'NotFoundError' ? 'No camera was found on this device.' : err.message || 'Live mode could not start.');
  }
}

// ---- marking the hoop. The overlay is drawn in the video's own pixels.
function layout() { $('liveOver').setAttribute('viewBox', `0 0 ${session.size.join(' ')}`); drawRing(); }
function drawRing() {
  const { hoop } = session, ring = $('ring');
  ring.toggleAttribute('hidden', !hoop || panel.dataset.mode === 'manual');
  if (hoop) for (const [k, v] of Object.entries({ cx: hoop.x, cy: hoop.y, rx: hoop.r, ry: hoop.r * 0.42 })) ring.setAttribute(k, v);
}
function setMode(mode) {
  panel.dataset.mode = mode;
  $('aim').hidden = mode !== 'aim'; $('liveFoot').hidden = mode === 'aim'; $('liveTaps').hidden = mode !== 'manual'; $('hoopAgain').hidden = mode === 'aim' || session.view !== 'side';
  const placed = !!session.hoop;
  for (const id of ['ringLess', 'ringMore', 'ringDone']) $(id).hidden = !placed;
  $('aimText').textContent = placed ? 'Fit the ring to the rim. Tap again to move it.' : 'Tap the hoop, so makes and misses can be counted.';
  drawRing();
}
function placeRing(e) {
  if (panel.dataset.mode !== 'aim' || !session || (e.type === 'pointermove' && !e.buttons)) return;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform($('liveOver').getScreenCTM().inverse());
  session.hoop = { x: p.x, y: p.y, r: session.hoop?.r ?? live.ringSize() }; setMode('aim');
}
for (const type of ['pointerdown', 'pointermove']) $('liveOver').addEventListener(type, placeRing);
const resizeRing = (k) => { session.hoop.r = Math.max(6, Math.min(session.size[0] / 6, session.hoop.r * k)); drawRing(); };
$('ringLess').addEventListener('click', () => resizeRing(1 / 1.12)); $('ringMore').addEventListener('click', () => resizeRing(1.12));
$('ringDone').addEventListener('click', () => { panel.classList.remove('lost'); session.byHand = false; live.setHoop(session.hoop); setMode('auto'); liveSay(''); });
$('noHoop').addEventListener('click', () => { session.hoop = null; session.byHand = true; live.setHoop(null); setMode('manual'); liveSay('Tap Make or Miss after each shot.'); });
$('hoopAgain').addEventListener('click', () => setMode('aim'));

// ---- the count
function renderCount(pop) {
  for (const kind of ['make', 'miss', 'unsure']) {
    const n = session.shots.filter((s) => s.result === kind).length, el = $('liveCount').querySelector(`[data-count=${kind}]`);
    el.firstElementChild.textContent = n; if (kind === 'unsure') el.hidden = !n;
    el.classList.toggle('pop', pop === kind);
  }
  if (pop) { flash = pop; showSignal(); setTimeout(() => { flash = null; showSignal(); }, 1400); }
  if (pop) setTimeout(() => $('liveCount').querySelector('.pop')?.classList.remove('pop'), 1500);
}
function setResult(shot, result) {
  shot.result = result; if (shot.card && result !== 'unsure') shot.card.shot.mark(result);
  if (shot.card) shot.card.shot.outcome = shot;
  if (live?.of.shots.includes(shot)) renderCount(result);
  keepDraft(shot.of ?? session);
}
// A tap marks the last shot, or the one being read when results are tapped by hand.
panel.addEventListener('click', (e) => {
  const kind = e.target.closest('button[data-count]')?.dataset.count, last = session?.shots.at(-1);
  if (!kind) return;
  if (panel.dataset.mode === 'manual' && (phase === 'hold' || phase === 'wait')) { tapFor = kind; liveSay('Got it. Counting once the shot is read.'); }
  else if (last) { last.by = 'you'; last.clip = null; setResult(last, kind); }
  else liveSay('No shot to mark yet.');
});

// ---- recording
function startRecording(mine, stream) {
  const type = ['video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, { ...(type && { mimeType: type }), videoBitsPerSecond: 4e6 }), parts = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const ended = new Promise((resolve) => { rec.onstop = resolve; });
  rec.onstart = () => { mine.recordedFrom = performance.now(); };
  rec.start(1000);
  const from = performance.now() - mine.recorded * 1000, clock = () => { const t = Math.floor((performance.now() - from) / 1000); $('recTime').textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; if (t >= MAX_RECORDING) endLive('Recording stopped at 10 minutes.'); };
  const timer = setInterval(clock, 500); clock(); $('recTime').hidden = false;
  mine.recorder = { async finish() {
    clearInterval(timer); mine.recorded = (performance.now() - from) / 1000; mine.recorder = null;
    if (rec.state !== 'inactive') rec.stop();
    await Promise.race([ended, wait(5000)]);
    const kind = (rec.mimeType || type || 'video/mp4').split(';')[0], now = new Date();
    if (parts.length) mine.parts.push({ from: mine.recordedFrom, file: new File(parts, `Session ${localDate()} ${now.toTimeString().slice(0, 8).replaceAll(':', '.')}.${kind.includes('mp4') ? 'mp4' : 'webm'}`, { type: kind, lastModified: now.getTime() }) });
  } };
}
$('liveRec').addEventListener('click', () => {
  if (session.recorder) { endLive('Session finished.'); return; }
  try { live.record(); } catch (err) { console.error(err); liveSay('This browser could not start recording. Shots are still being measured.'); return; }
  $('liveStop').hidden = true; $('liveRec').classList.add('on'); $('liveRec').lastElementChild.textContent = 'Finish';
  liveSay('Recording. Keep the phone still.');
});

// ---- a call, the lock button or another app
// The camera cannot run while the page is away, so the session waits with its shots kept.
function pauseLive() {
  const was = live, mine = was.of; live = null;
  mine.recording = !!mine.recorder; mine.stopping = Promise.race([was.stop().catch((err) => console.error(err)), new Promise((r) => setTimeout(r, 8000))]).then(() => keepDraft(mine)); // never leave Carry on waiting for long
  phase = flash = null; keepDraft(mine); showPause(mine);
}
function showPause(mine, text) {
  const n = mine.shots.length; panel.hidden = false; $('livePause').hidden = false; $('liveStart').disabled = true;
  $('pauseHead').textContent = n ? `Paused. ${n} ${n === 1 ? 'shot is' : 'shots are'} kept.` : 'Paused.';
  $('pauseText').textContent = text ?? `The camera stops when a call comes in or the screen locks.${mine.hoop ? ' When you carry on, check that the ring is still on the rim.' : ''}`;
}
$('pauseGo').addEventListener('click', async () => { const mine = session; $('pauseGo').disabled = true; $('pauseGo').textContent = 'Opening…'; await mine.stopping; $('pauseGo').textContent = 'Carry on'; $('pauseGo').disabled = false; goLive(mine); });
$('pauseEnd').addEventListener('click', () => endLive('Session finished.', session));

// Results so far are also kept on the device, in case the phone closes the page.
const DRAFT = 'shotlab.draft';
function keepDraft(mine) {
  if (!mine?.shots) return;
  const cards = mine.cards ?? mine.shots.map((s) => s.card).filter(Boolean), records = cards.filter((c) => c.shot.unsaved).map((c) => c.shot.record);
  try { records.length ? localStorage.setItem(DRAFT, JSON.stringify(records)) : localStorage.removeItem(DRAFT); } catch { /* the page still holds them */ }
}
function offerDraft() {
  let kept = []; try { kept = JSON.parse(localStorage.getItem(DRAFT) || '[]').filter((s) => !store.shots.some((x) => x.id === s.id)); } catch { /* nothing kept */ }
  if (!kept.length || session || !$('recap').hidden) return;
  const box = $('recap'), status = h('span', { role: 'status' }), clear = () => { localStorage.removeItem(DRAFT); box.hidden = true; };
  box.hidden = false; box.replaceChildren(h('h2', {}, `${kept.length} ${kept.length === 1 ? 'shot' : 'shots'} not saved yet`), h('p', {}, `From ${kept[0].session}, ${kept.filter((s) => s.result === 'make').length} made. The page closed before you saved them.`),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => { try { await store.saveAll(kept); clear(); } catch { status.textContent = 'Could not save. Try again.'; } } }, 'Save them'), h('button', { onclick: clear }, 'Throw away'), status));
}
ready.then(offerDraft);

// ---- after the session
async function endLive(text, waiting) {
  const ending = live, mine = ending?.of ?? waiting; live = null; $('livePause').hidden = true;
  panel.hidden = true; document.body.classList.remove('live'); if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('liveStart').disabled = false; liveSay(text);
  if (!mine) { $('files').disabled = false; return; }
  mine.busy = { p: 0, text: 'Finishing up…' };
  if (mine.shots.length || mine.recorder || mine.parts.length) { renderRecap(mine); $('recap').scrollIntoView(); }
  try { await (ending ? ending.stop() : mine.stopping); } catch (err) { console.error(err); }
  mine.cards = mine.shots.map((s) => s.card).filter(Boolean);
  $('results').hidden = true; // so a live card is not saved and then replaced
  if (mine.parts.length) await analyseRecording(mine);
  $('results').hidden = false;
  mine.busy = null; $('files').disabled = false;
  if (mine.shots.length || mine.parts.length) renderRecap(mine);
  keepDraft(mine);
}

// The recording gives finer pictures and catches shots the live view missed. Results already
// counted carry over; the rest are judged from the video.
async function analyseRecording(mine) {
  const cards = [], used = new Set(), all = mine.parts.length; mine.problems = [];
  $('liveStart').disabled = true;
  const lock = await navigator.wakeLock?.request('screen').catch(() => null); // a sleeping phone would stop the analysis
  for (const [i, part] of mine.parts.entries()) {
    const own = [], had = new Set(used);
    try {
      if (cancelled) break;
      const got = await analyse(part.file, mine.cfg, (p, text) => { mine.busy = { p: (i + p) / all, text: all > 1 ? `Part ${i + 1} of ${all}. ${text}` : text }; renderRecap(mine); }, (card) => own.push(card), (at) => {
        const when = (s) => Math.abs((s.releasedAt - part.from) / 1000 - at);
        const twin = mine.shots.filter((s) => !used.has(s) && when(s) < 0.8).sort((a, b) => when(a) - when(b))[0];
        if (twin) used.add(twin);
        return { hoop: twin?.hoop ?? mine.hoop, result: twin?.result === 'make' || twin?.result === 'miss' ? twin.result : null };
      });
      if (got.cards) mine.arcs ??= await stillOf(got.video, got.data);
      mine.problems.push(...got.problems); cards.push(...own);
    } catch (err) {
      if (!cancelled) console.error(err);
      mine.problems.push(cancelled ? 'Analysis stopped. The shots read live are below.' : `The recording could not be analysed. The shots read live are below, and you can still save the video.`);
      for (const s of used) if (!had.has(s)) used.delete(s);
    }
  }
  $('liveStart').disabled = false; lock?.release().catch(() => {});
  if (!cards.length) return;
  for (const s of used) s.card?.remove(); // the recording's card replaces the live one
  $('results').prepend(...cards);
  mine.cards = [...cards, ...mine.shots.filter((s) => !used.has(s) && s.card).map((s) => s.card)];
}

function renderRecap(mine) {
  const box = $('recap'), { busy } = mine;
  if (mine !== session && busy) return;
  const cards = (mine.cards ?? []).filter((c) => c.isConnected), results = busy ? mine.shots.map((s) => s.result) : cards.map((c) => c.shot.result);
  const made = results.filter((r) => r === 'make').length, decided = made + results.filter((r) => r === 'miss').length;
  const open = busy ? [] : cards.filter((c) => !c.shot.result), unsaved = busy ? [] : cards.filter((c) => c.shot.unsaved);
  for (const c of cards) c.shot.changed = () => { if (!mine.busy) { renderRecap(mine); keepDraft(mine); } };
  const status = h('span', { role: 'status' });
  box.hidden = false;
  if (busy && box.querySelector('progress') && box.dataset.of === String(mine.shots.length)) { box.querySelector('progress').value = busy.p; box.querySelector('.now').textContent = busy.text; return; }
  box.dataset.of = busy ? mine.shots.length : '';
  box.replaceChildren(...[h('span', { class: 'chip' }, 'Session finished'),
    open.length ? [h('h3', {}, `${open.length} ${open.length === 1 ? 'shot' : 'shots'} to check first`), ...open.map(checkRow)] : '',
    busy ? '' : takeaway(cards, mine.memo ??= {}),
    h('h2', {}, decided ? `${made} of ${decided} made` : results.length ? `${results.length} ${results.length === 1 ? 'shot' : 'shots'}` : busy ? 'Reading your session' : 'No shots found'),
    busy ? [h('p', { class: 'now' }, busy.text), h('progress', { max: 1, value: busy.p }), h('p', { class: 'muted' }, 'Keep this page open until it finishes.'),
      mine.recorder ? h('div', { class: 'row' }, h('button', { onclick: () => { cancelled = true; } }, 'Stop analysing')) : '']
      : [...(mine.problems ?? []).map((p) => h('p', {}, p)),
        cards.length ? h('p', {}, unsaved.length ? 'Each shot is below. Check them, then save.' : open.length ? '' : 'All shots are saved.') : '',
        h('div', { class: 'row' }, unsaved.length ? h('button', { class: 'primary', onclick: async (e) => { e.target.disabled = true; for (const c of unsaved) await c.shot.save(); } }, `Save ${unsaved.length} ${unsaved.length === 1 ? 'shot' : 'shots'}`) : '',
          mine.parts.map(({ file }, i) => h('button', { onclick: () => saveFile(file.name, file, file.type, status) }, mine.parts.length > 1 ? `Save video ${i + 1}` : 'Save video')), status),
        arcs(mine.arcs, cards)]].flat(3).filter((x) => x !== ''));
}
// ---------- every flight together ----------
// A picture of the scene to draw on.
async function stillOf(video, data) {
  const k = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight)), c = h('canvas', { width: Math.round(video.videoWidth * k), height: Math.round(video.videoHeight * k) });
  try { await takeTurn(video, async () => { await seek(video, data.times[0]); c.getContext('2d').drawImage(video, 0, 0, c.width, c.height); }); } catch { /* the lines still make sense on black */ }
  return { c, k };
}
function arcs(still, cards) {
  const list = cards.map((c) => c.shot).filter((s) => s.flight);
  if (!still || list.length < 2) return '';
  const canvas = h('canvas', { width: still.c.width, height: still.c.height, role: 'img', 'aria-label': 'The flight of every traced shot' });
  paintAll(canvas, still.c, list, still.k);
  const of = (result) => list.filter((s) => s.result === result).map((s) => s.flight), land = (f) => mean(f.map((x) => x.landing));
  const row = (result, name) => { const f = of(result); if (!f.length) return ''; const cm = Math.round(land(f) * 100);
    return h('tr', {}, h('th', { class: result }, `${f.length} ${name}`), h('td', {}, `${Math.round(mean(f.map((x) => x.entry)))}°`), h('td', {}, `${mean(f.map((x) => x.peak)).toFixed(1)} m`), h('td', {}, cm ? `${Math.abs(cm)} cm ${cm > 0 ? 'long' : 'short'}` : 'Centre')); };
  const tell = (result, name) => { const f = of(result); if (!f.length) return ''; const d = landed(land(f)), steep = arc(mean(f.map((x) => x.entry))).short.toLowerCase();
    return h('li', { class: result }, h('strong', {}, `${f.length} ${name}. `), `On average ${d.size ? `${d.size} ${d.short.toLowerCase()}` : 'down the middle'}, with a ${steep} arc.`); };
  return h('div', { class: 'arcs' }, h('h3', {}, 'Every shot together'), canvas, h('ul', {}, tell('make', 'made'), tell('miss', 'missed')),
    h('details', {}, h('summary', {}, 'The numbers'), h('table', {}, h('thead', {}, h('tr', {}, ['', 'Entry angle', 'Peak above rim', 'Landed'].map((t) => h('th', {}, t)))), h('tbody', {}, row('make', 'made'), row('miss', 'missed'))),
      h('p', {}, 'Averages. With few shots, a difference here can be chance.')));
}

// ---------- the one takeaway ----------
// Made once per set of results, because drawing the two pictures takes a moment.
function takeaway(cards, box) {
  const done = cards.map((c) => c.shot).filter((s) => s.result && !s.busy); if (!done.length) return '';
  const tally = {}; for (const s of done) { const k = `${s.kind} ${s.record.type}`; tally[k] = (tally[k] ?? 0) + 1; }
  const most = Object.entries(tally).sort((a, b) => b[1] - a[1])[0][0], same = done.filter((s) => `${s.kind} ${s.record.type}` === most), { view, hand, type } = same[0].record;
  const stamp = same.map((s) => s.record.id + s.result + !!s.flight + s.record.metrics.kneeDip).join() + store.shots.length; if (box.stamp === stamp) return box.said;
  const ids = new Set(same.map((s) => s.record.id)), today = same.map((s) => s.record), saved = store.shots.filter((s) => s.view === view && s.hand === hand && s.type === type && !ids.has(s.id));
  const told = readSession({ today, saved, view }), status = h('span', { role: 'status' });
  let run = 0, best = 0; for (const c of cards) { run = c.shot.result === 'make' ? run + 1 : 0; best = Math.max(best, run); }
  const pair = h('div', { class: 'pair' });
  box.stamp = stamp;
  box.said = h('div', { class: 'take' }, h('h2', {}, told.head), h('p', {}, told.body), h('p', { class: 'cue' }, told.cue),
    told.key ? h('div', { class: 'row' }, h('button', { onclick: async (e) => {
      try { await store.save({ id: 'focus', kind: 'focus', key: told.key, text: told.cue, type, zone: 'all', view, hand, since: Date.now() }); e.target.disabled = true; status.textContent = 'Saved. Insights will check whether it helps.'; } catch { status.textContent = 'Could not save.'; }
    } }, 'Work on this'), status) : '',
    best >= 3 ? h('p', {}, `Best run: ${best} in a row.`) : '', pair,
    h('details', {}, h('summary', {}, 'How sure is this?'), h('p', {}, told.sure, told.source ? [' ', link(told.source), '.'] : ''),
      h('p', {}, 'Where it can, a tip gives you something to picture or aim at rather than a joint to think about. In one small study, college players made more free throws when told to focus on the basket than when told to focus on their wrist. ', link('cues'), '.')));
  const pick = (result) => { const g = same.filter((s) => s.result === result); if (told.key && told.key !== 'miss') { const v = (s) => s.record.metrics[told.key], avg = mean(g.map(v).filter(Number.isFinite)); return g.filter((s) => Number.isFinite(v(s))).sort((a, b) => Math.abs(v(a) - avg) - Math.abs(v(b) - avg))[0]; } return g.at(-1); };
  const one = pick('make'), two = pick('miss'), key = moment(told.key), when = { dip: 'at the lowest point', set: 'before the push', release: 'letting go' }[key];
  if (one && two) Promise.all([one.picture(key), two.picture(key)]).then(([a, b]) => { if (a && b) pair.replaceChildren(h('figure', {}, a, h('figcaption', {}, `✓ A make, ${when}`)), h('figure', {}, b, h('figcaption', {}, `✕ A miss, ${when}`))); }).catch(console.error);
  return box.said;
}

// An uploaded video does not say where the hoop is. One tap does, and then every shot in it
// can be traced and judged.
async function hoopPrompt({ video, data, cards }, cfg) {
  const still = await stillOf(video, data), { k } = still, canvas = h('canvas', { width: still.c.width, height: still.c.height }), lm = data.frames[cards[0].shot.start].lm;
  let hoop = null; const body = lm ? Math.max(...lm.map((p) => p.y)) - Math.min(...lm.map((p) => p.y)) : video.videoHeight / 2;
  const paint = () => { const g = canvas.getContext('2d'); g.drawImage(still.c, 0, 0); if (!hoop) return; g.lineWidth = 3; g.strokeStyle = '#dcfb55'; g.beginPath(); g.ellipse(hoop.x * k, hoop.y * k, hoop.r * k, hoop.r * k * 0.42, 0, 0, 7); g.stroke(); };
  const size = (f) => () => { hoop.r = Math.max(5, Math.min(video.videoWidth / 6, hoop.r * f)); paint(); };
  const less = h('button', { disabled: true, 'aria-label': 'Smaller ring', onclick: size(1 / 1.1) }, '−'), more = h('button', { disabled: true, 'aria-label': 'Bigger ring', onclick: size(1.1) }, '+'), status = h('span', { role: 'status' });
  const go = h('button', { class: 'primary', disabled: true, onclick: async () => {
    for (const b of [go, less, more, $('files'), $('liveStart')]) b.disabled = true;
    cancelled = false; $('progress').hidden = false; const tracks = [], left = cards.filter((c) => c.isConnected);
    try {
      for (const [i, card] of left.entries()) {
        const t = await readFlight(video, data, card.shot.start, cfg.hand, hoop, (p) => { const text = `Following the ball, shot ${i + 1} of ${left.length}`; $('bar').value = (i + p) / left.length; $('progressText').textContent = status.textContent = text; });
        tracks.push({ ...t, card });
        if (!card.shot.result && ['make', 'miss'].includes(t.verdict.result)) card.shot.mark(t.verdict.result);
      }
      giveFlights(video, data, tracks); const box2 = h('div', { class: 'traced' }), memo = {}, fill = () => { const now = left.filter((c) => c.isConnected); box2.replaceChildren(takeaway(now, memo), arcs(still, now)); };
      for (const c of left) c.shot.changed = fill; fill(); box.replaceWith(box2);
    } catch (err) { if (!cancelled) console.error(err); status.textContent = cancelled ? 'Stopped.' : 'The ball could not be traced in this video.'; for (const b of [go, less, more]) b.disabled = false; }
    $('progress').hidden = true; $('files').disabled = $('liveStart').disabled = false;
  } }, `Trace ${cards.length} ${cards.length === 1 ? 'shot' : 'shots'}`);
  const at = (e) => { if (e.type === 'pointermove' && !e.buttons) return; const r = canvas.getBoundingClientRect(); hoop = { x: (e.clientX - r.left) / r.width * video.videoWidth, y: (e.clientY - r.top) / r.height * video.videoHeight, r: hoop?.r ?? body * 0.075 }; for (const b of [go, less, more]) b.disabled = false; paint(); };
  canvas.addEventListener('pointerdown', at); canvas.addEventListener('pointermove', at);
  const box = h('div', { class: 'mark' }, h('h3', {}, 'See the ball\'s flight'), h('p', {}, 'Tap the hoop, then fit the ring to the rim. Each shot is then traced, and marked as a make or a miss where that is clear. The camera must not move during the video.'), canvas, h('div', { class: 'row' }, less, more, go, status));
  paint(); return box;
}

// A shot that could not be judged, with its moments at the hoop playing in a loop.
function checkRow(card) {
  const clip = card.shot.outcome?.clip, screen = clip?.length ? h('canvas', { width: EYE, height: EYE, role: 'img', 'aria-label': 'The ball at the hoop' }) : null;
  if (screen) { const ctx = screen.getContext('2d'); let i = 0;
    const play = () => { if (i && !screen.isConnected) return; ctx.putImageData(new ImageData(new Uint8ClampedArray(clip[i++ % clip.length]), EYE, EYE), 0, 0); setTimeout(play, i % clip.length ? 80 : 700); }; play(); }
  return h('div', { class: 'check1' }, screen, h('div', {}, h('strong', {}, card.querySelector('h3').textContent.split(',')[0]), h('small', {}, screen ? 'Too close to call' : 'Did it go in?')),
    h('button', { onclick: () => card.shot.mark('miss') }, 'Miss'), h('button', { class: 'make', onclick: () => card.shot.mark('make') }, 'Make'));
}

// Shows what to change while the camera is being set up or moved. Never spoken: by the time
// a sentence is finished, the picture has changed.
function watchFraming(hand) {
  const recent = [];
  return (lm, width, height) => {
    const now = framing(lm, width, height, hand);
    drawBody(lm, width, now.state === 'ok');
    recent.push(now.state); if (recent.length > 3) recent.shift();
    if (frameNow && now.state === frameNow.state && now.do === frameNow.do && now.edge === frameNow.edge) { frameNow = now; drawChecks(); return; }
    if (recent.filter((c) => c === now.state).length < 2) return; // ignore single flickers
    frameNow = now; drawChecks(); showSignal();
  };
}
// Corners around the player, following every look.
function drawBody(lm, width, good) {
  const box = $('bodyBox'), on = lm && phase !== 'hold' && phase !== 'wait';
  box.toggleAttribute('hidden', !on); if (!on) return;
  const k = session.size[0] / width, [W, H] = session.size, scale = Math.max(panel.clientWidth / W, panel.clientHeight / H);
  const rim = 16 / scale; // the corners stay inside what the camera sees
  const xs = lm.map((p) => p.x * k), ys = lm.map((p) => p.y * k), tall = Math.max(...ys) - Math.min(...ys), fit = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const l = fit(Math.min(...xs) - tall * 0.08, rim, W - rim), r = fit(Math.max(...xs) + tall * 0.08, rim, W - rim);
  const t = fit(Math.min(...ys) - tall * 0.12, rim, H - rim), b = fit(Math.max(...ys) + tall * 0.04, rim, H - rim), c = Math.min(r - l, b - t) * 0.25;
  box.setAttribute('d', `M${l} ${t + c}V${t}H${l + c}M${r - c} ${t}H${r}V${t + c}M${r} ${b - c}V${b}H${r - c}M${l + c} ${b}H${l}V${b - c}`);
  box.setAttribute('class', good ? 'good' : '');
}
function drawChecks() {
  const checks = frameNow?.checks;
  panel.dataset.edge = phase === 'hold' || phase === 'wait' ? '' : frameNow?.edge ?? '';
  for (const el of $('frameChecks').children) el.className = !checks ? '' : checks[el.dataset.check] ? 'yes' : 'no';
  $('aimFix').textContent = frameNow && frameNow.state !== 'ok' ? `${{ up: '↑ ', down: '↓ ', left: '← ', right: '→ ' }[frameNow.arrow] ?? ''}${frameNow.do}. ${frameNow.why}` : '';
  $('frameChecks').classList.toggle('done', frameNow?.state === 'ok');
}
$('liveStop').addEventListener('click', () => endLive('Session finished.'));
document.addEventListener('visibilitychange', () => { if (document.hidden && live) pauseLive(); });

for (const v of ['side', 'front']) for (const d of METRICS[v]) if (!d.rough && !d.traced && d.key !== 'followHold' && !$('liveMeasure').querySelector(`[value="${d.key}"]`)) $('liveMeasure').append(h('option', { value: d.key }, d.label));

// As soon as the body is tracked: show the number, unless it is the one that needs the ball.
function liveShot(shot, view, hand) {
  session.shots.push(shot);
  shot.n = session.shots.length; shot.of = session; shot.view = view; shot.hand = hand; shot.result = null; shot.hoop = session.hoop;
  if (tapFor) { shot.by = 'you'; setResult(shot, tapFor); tapFor = null; }
  shot.cfg = { ...Object.fromEntries([...SETTINGS, 'session'].map((k) => [k, $(k).value])), view, hand };
  const body = measure(shot.data.frames, shot.release, hand, view);
  if (view === 'side' && $('liveMeasure').value === 'releaseAngle') {
    $('liveValue').textContent = ''; $('liveSpeed').textContent = ''; $('liveNote').textContent = `Shot ${shot.n}: following the ball…`;
  } else shot.said = callOut(shot, body);
}

// Then follow the ball and make the card. Stopping early keeps the shot, without its ball angle.
async function finishLiveShot(shot, detectBall) {
  const { source, data, n, view, hand, cfg } = shot;
  let ball = null, { release } = shot;
  if (detectBall) {
    try { ball = await trackBall(source, data, release, hand, () => {}, detectBall); }
    catch (err) { if (err.message !== 'stopped') console.error(err); }
    release = settleRelease(data.frames, release, ball);
  }
  const card = await shotCard({ name: `Live shot ${n}`, lastModified: Date.now() }, source, data, release, cfg, 0, 1, ball, shot);
  shot.card = card; if (['make', 'miss'].includes(shot.result) && card.shot.result !== shot.result) card.shot.mark(shot.result);
  $('results').prepend(card);
  recentLive.push({ source, release });
  if (recentLive.length > 20) { const old = recentLive.shift(); old.source.forget(old.release); } // older shots keep one picture
  const got = measure(data.frames, release, hand, view);
  if (view === 'side') got.metrics.releaseAngle = ball?.angle ?? null;
  if (live?.of === shot.of && n === shot.of.shots.length && (shot.said === undefined || shot.said !== got.metrics[shot.key])) callOut(shot, got); // the ball moved the release
}

// Report one number, against the player's own makes. Single shots are noisy, so it only
// says "different" beyond 2 SD, and never gives an instruction.
function callOut(shot, { metrics, problem }) {
  const { n, view, hand } = shot, type = area(shot.cfg.zone).type, first = shot.said === undefined;
  const def = METRICS[view].find((d) => d.key === (shot.key ?? $('liveMeasure').value)) ?? METRICS[view][0], value = metrics[def.key];
  shot.key = def.key;
  const makes = store.shots.filter((s) => s.result === 'make' && s.view === view && s.hand === hand && s.type === type).map((s) => s.metrics[def.key]).filter(Number.isFinite);
  const known = makes.length >= MIN_PER_GROUP, away = known && value != null ? (value - mean(makes)) / sd(makes) : 0;
  const words = !known || value == null ? '' : Math.abs(away) > 2 ? `You ${seen(def.key, away > 0)} than on your makes` : 'Like your makes';
  $('liveValue').textContent = '';
  $('liveNote').textContent = value == null ? `Shot ${n}: not read clearly.` : words ? `Shot ${n}: ${words}.` : `Shot ${n} read.`;
  if (first) $('liveSpeed').textContent = value == null ? '' : `${def.label}: ${fmt(def, value)}${known ? `, your makes average ${fmt(def, mean(makes))}` : ''}.`;
  liveSay({ legs: `Shot ${n}: your feet were cut off or hidden, so leg measures may be blank.`, side: `Shot ${n}: your ${hand} arm was hidden.`, arm: `Shot ${n}: your shooting arm was hard to see.` }[problem === 'legs' || problem === 'side' ? problem : problem ? 'arm' : ''] ?? '');
  if (first && words && $('liveVoice').checked) speak(`${words}.`);
  return value;
}

// The big signal, readable from the court. Shots are watched for in every phase.
const SIGNAL = { shoot: 'Shoot', hold: 'Hold', wait: 'Wait' };
let phase = null, frameNow = null, tones = null, flash = null;
function setPhase(next) {
  if (phase && phase !== next && next !== 'wait') beep(next === 'shoot' ? [660, 990] : [440]);
  phase = next; showSignal();
}
function showSignal() {
  const bad = phase === 'shoot' && frameNow && frameNow.state !== 'ok', box = $('liveSignal');
  // On the scoreboard the result takes the whole screen for a moment, unless a shot is under way.
  const news = flash && panel.classList.contains('wide') && phase === 'shoot' && panel.dataset.mode !== 'aim' ? flash : null;
  box.className = panel.dataset.signal = news ?? (bad ? 'fix' : phase ?? '');
  box.querySelector('strong').textContent = news ? { make: 'Made', miss: 'Missed', unsure: 'Unsure' }[news] : bad ? frameNow.do : SIGNAL[phase] ?? 'Starting';
  box.querySelector('strong').style.setProperty('--letters', box.querySelector('strong').textContent.length);
  box.querySelector('span').textContent = news ? (news === 'unsure' ? 'Settle it at the end.' : '') : bad ? frameNow.why : { shoot: frameNow ? 'Whole body in view.' : 'Looking for you…', hold: 'Shot seen. Keep your arm up.', wait: 'Reading your shot.' }[phase] ?? '';
  box.querySelector('svg').dataset.arrow = bad && !news ? frameNow.arrow : '';
  if (phase === 'hold' || phase === 'wait') $('bodyBox').toggleAttribute('hidden', true);
  drawChecks();
}
function beep(notes) {
  if (!tones || !$('liveSound').checked) return;
  notes.forEach((hz, i) => {
    const o = tones.createOscillator(), g = tones.createGain(), t = tones.currentTime + i * 0.12;
    o.frequency.value = hz; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(g).connect(tones.destination); o.start(t); o.stop(t + 0.17);
  });
}

// The scoreboard fills the screen with one word and the count, for reading from the court.
function setBoard(on) { panel.classList.toggle('wide', on); $('boardSwap').textContent = on ? 'Show camera' : 'Scoreboard'; }
$('boardSwap').addEventListener('click', () => { setBoard(!panel.classList.contains('wide')); showSignal(); });

let voice = null;
// Outside Claude, fall back to the phone's or laptop's own voice.
const ownVoice = !window.claude && window.speechSynthesis && { async speak(text) { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'en'; speechSynthesis.speak(u); } };
if (window.claude) window.claude.use('tts').then((t) => { voice = t; $('voiceRow').hidden = !t; }, () => {});
else if (ownVoice) { voice = ownVoice; $('voiceRow').hidden = false; }
function speak(text) { voice?.speak(text, { language: 'en' }).catch((err) => { if (err?.code === 'not_granted') { voice = null; $('voiceRow').hidden = true; } }); }

// ---------- shots tab ----------
const sortShots = () => [...store.shots].sort((a, b) => a.session.localeCompare(b.session) || a.order - b.order);

function csv() {
  const keys = [...new Set([...METRICS.side, ...METRICS.front].map((m) => m.key))];
  const cols = ['id', 'quick', 'session', 'order', 'clip', 'view', 'hand', 'type', 'zone', 'fatigue', 'pressure', 'result', 'missDir', 'quality', 'fps'];
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; // no spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [[...cols, ...keys].join(','), ...sortShots().map((s) =>
    [...cols.map((c) => cell(s[c])), ...keys.map((k) => cell(s.metrics[k]))].join(','))].join('\n');
}
const exportCsv = (status) => saveFile('shot-lab.csv', csv(), 'text/csv', status);
async function saveFile(filename, data, type, status) {
  const file = new File([data], filename, { type }), video = type.startsWith('video');
  try {
    if (window.claude) {
      const downloads = await window.claude.use('downloads');
      if (!downloads) throw new Error('unavailable');
      await downloads.save({ filename, data });
    } else if ((navigator.standalone || (video && matchMedia('(pointer: coarse)').matches)) && navigator.canShare?.({ files: [file] })) {
      // From the iPhone home screen a plain download can fail, and sharing can put a video in Photos.
      await navigator.share({ files: [file] });
    } else {
      const a = h('a', { href: URL.createObjectURL(file), download: filename });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    return true;
  } catch (e) { status.textContent = e.name === 'AbortError' ? '' : 'The file was not saved.'; return false; }
}

// ---------- backup ----------
const BACKUP = 'shotlab.backup';
let dataSaid = '';
function dataCard() {
  const docs = [...new Map([...raw, ...Object.values(pending)].map((d) => [d.id, d])).values()], total = countShots(docs), status = h('p', { role: 'status' }, dataSaid);
  let last = null; try { last = JSON.parse(localStorage.getItem(BACKUP)); } catch { /* never */ }
  const fresh = Math.max(0, total - (last?.total ?? 0)), input = h('input', { type: 'file', id: 'restore', accept: '.json,.csv,application/json,text/csv', hidden: true, onchange: async () => {
    const file = input.files[0]; input.value = ''; if (!file) return;
    try {
      const { add, had, bad } = unpack(await file.text(), docs); await ready; if (add.length) await store.saveAll(add);
      dataSaid = `Brought back ${countShots(add)} shots.${had ? ` ${had} were already here.` : ''}${bad ? ` ${bad} could not be read and were left out.` : ''}`;
    } catch (err) { console.error(err); dataSaid = 'That file is not a Shot Lab backup. Nothing was changed.'; }
    renderShots();
  } });
  return h('div', { class: 'card data' }, h('h2', {}, 'Keep your shots safe'),
    h('p', {}, window.claude ? 'Your shots are saved to your Claude account.' : 'Your shots live in this browser only. Clearing its data or changing phones would lose them. The home screen icon and Safari can each keep their own.'),
    h('p', {}, !total ? 'Changing phones? Bring your shots back from a backup.' : !last ? `${total} shots, never backed up.` : fresh ? `${fresh} new ${fresh === 1 ? 'shot' : 'shots'} since your backup on ${last.day}.` : `All backed up on ${last.day}.`),
    h('div', { class: 'row' }, total ? h('button', { class: 'primary', onclick: async () => {
      if (await saveFile(`shot-lab-backup-${localDate()}.json`, pack(docs), 'application/json', status)) { try { localStorage.setItem(BACKUP, JSON.stringify({ day: localDate(), total })); } catch { /* only the reminder is lost */ } dataSaid = 'Backup made. Keep the file somewhere safe, such as iCloud Drive.'; renderShots(); }
    } }, 'Back up now') : '', h('button', { onclick: () => input.click() }, 'Bring shots back'), input), status);
}

function renderShots() {
  const root = $('view-shots');
  const shots = sortShots().reverse().filter((s) => !s.quick);
  if (!shots.length && !store.logs.length) { root.replaceChildren(dataCard(), h('div', { class: 'card' }, 'No saved shots yet. Analyse a clip and save its shots, or use Log to record shots without filming.')); return; }
  const status = h('span', { class: 'muted', role: 'status' });
  const logs = [...store.logs].sort((a, b) => b.entries[0].t - a.entries[0].t);
  root.replaceChildren(dataCard(), h('div', { class: 'card' },
    h('h2', {}, 'Saved shots'), h('div', { class: 'row' }, h('button', { onclick: () => exportCsv(status) }, 'Export CSV'), status),
    logs.length ? h('div', {}, h('h3', {}, 'Quick logs'), h('div', { class: 'scroll' }, h('table', {}, h('tbody', {}, logs.map((log) => {
      const list = unpackLog(log); let armed = false;
      return h('tr', {}, h('td', {}, log.session), h('td', {}, `${list.filter((s) => s.result === 'make').length}/${list.length} made`),
        h('td', {}, [...new Set(list.map((s) => area(s.zone).label))].join(', ')),
        h('td', {}, h('button', { onclick: async (e) => {
          if (!armed) { armed = true; e.target.textContent = 'Confirm delete'; return; }
          try {
            await store.remove(log.id);
            delete pending[log.id]; keepPending();
            if (logging?.id === log.id) logging = null;
            take(raw.filter((d) => d.id !== log.id)); refresh();
          } catch { status.textContent = 'Could not delete.'; }
        } }, 'Delete')));
    }))))) : '',
    !shots.length ? '' : h('h3', {}, 'Filmed shots'),
    !shots.length ? '' : h('div', { class: 'scroll' }, h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, ['Result', 'Shot from', 'Session and clip', 'View and tracking', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, shots.map((s) => {
        let armed = false;
        return h('tr', {},
          h('td', { class: 'res' }, h('span', { class: 'key ' + (s.result === 'make' ? 'make' : 'miss') }), (s.result === 'make' ? 'Make' : 'Miss') + (s.missDir ? `, ${s.missDir}` : '')),
          h('td', {}, h('select', { 'aria-label': 'Shot from', onchange: async (e) => {
            try { await store.save({ ...s, zone: e.target.value, type: area(e.target.value).type }); } catch { status.textContent = 'Could not save.'; }
          } }, s.zone ? null : h('option', { value: '', selected: true, disabled: true }, `${TYPE[s.type] || s.type}, spot not set`),
          AREAS.map((a) => h('option', { value: a.id, selected: a.id === s.zone }, a.label)))),
          h('td', { class: 'meta' }, `${s.session}, ${s.clip}`),
          h('td', { class: 'meta' }, `${s.view === 'front' ? 'Front' : 'Side'}, ${Math.round(s.quality * 100)}% tracked`),
          h('td', { class: 'act' }, h('button', { onclick: async (e) => {
            if (!armed) { armed = true; e.target.textContent = 'Confirm delete'; return; }
            try { await store.remove(s.id); } catch { status.textContent = 'Could not delete.'; }
          } }, 'Delete')));
      }))))));
}

// ---------- insights tab ----------
const filters = { view: 'side', type: 'all', hand: 'all', zone: 'all' };
let tipEl = null;

function stripPlot(row) {
  const W = window.innerWidth < 600 ? 340 : 640, H = 74, L = 52, R = 14; // keeps text legible on phones
  const all = [...row.makes, ...row.misses];
  let lo = Math.min(...all), hi = Math.max(...all);
  if (lo === hi) { const pad = Math.abs(lo) * 0.05 || 0.5; lo -= pad; hi += pad; }
  const x = (v) => L + (v - lo) / (hi - lo) * (W - L - R);
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${row.def.label}: makes and misses` });
  [['Makes', row.makes, 18, 'var(--make)'], ['Misses', row.misses, 46, 'var(--miss)']].forEach(([name, vals, y, color]) => {
    svg.append(h('text', { x: 0, y: y + 4 }, name), h('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: 'var(--line)' }));
    vals.forEach((v, i) => svg.append(h('circle', { cx: x(v), cy: y + ((i % 3) - 1) * 5, r: name === 'Makes' ? 4.5 : 3.8, fill: name === 'Makes' ? color : 'var(--panel)', stroke: name === 'Makes' ? 'var(--panel)' : color, 'stroke-width': name === 'Makes' ? 1.5 : 2.2 },
      h('title', {}, fmt(row.def, v)))));
    if (vals.length) svg.append(h('rect', { x: x(mean(vals)) - 1.5, y: y - 12, width: 3, height: 24, fill: 'var(--text)' }, h('title', {}, `Mean ${fmt(row.def, mean(vals))}`)));
  });
  svg.append(h('text', { x: L, y: H - 2 }, fmt(row.def, lo)), h('text', { x: W - R, y: H - 2, 'text-anchor': 'end' }, fmt(row.def, hi)));
  return svg;
}

const VERDICT = { differs: 'Differs', possible: 'Possible: collect more', none: 'No clear difference', need: 'Not enough shots' };

function contextTable(title, shots, keyOf, labels) {
  const rows = Object.entries(labels).map(([k, label]) => {
    const group = shots.filter((s) => keyOf(s) === k);
    const made = group.filter((s) => s.result === 'make').length;
    const [lo, hi] = wilson(made, group.length);
    return group.length ? h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, `${made}/${group.length}`),
      h('td', { class: 'num' }, `${Math.round(made / group.length * 100)}%`),
      h('td', { class: 'num' }, `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`)) : null;
  }).filter(Boolean);
  return rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, title), h('th', { class: 'num' }, 'Made'), h('th', { class: 'num' }, 'Rate'), h('th', { class: 'num' }, '95% range'))), h('tbody', {}, rows)) : null;
}

// Early or late half of each session, by clip order.
function halves(shots) {
  const out = new Map();
  shots = shots.filter((s) => !s.set); // a set entered at once has no order
  for (const session of new Set(shots.map((s) => s.session))) {
    const list = shots.filter((s) => s.session === session);
    if (list.length >= 4) list.forEach((s, i) => out.set(s.id, i < list.length / 2 ? 'early' : 'late'));
  }
  return out;
}

// The feedback: one thing to try, then the conditions, miss pattern and form it was drawn from.
const pct = (x) => `${Math.round(x * 100)}%`;
const link = (key) => h('a', { href: SOURCES[key].url, target: '_blank', rel: 'noopener' }, SOURCES[key].name);

function feedbackCard(base, shots, rows) {
  const items = [], tries = [];
  const say = (title, ...body) => items.push(h('div', { class: 'metric' }, h('h3', {}, title), h('p', {}, ...body)));

  const conditions = [
    ['tired', 'fresh', conditionEffect(base, (s) => s.fatigue === 'tired', (s) => s.fatigue === 'fresh', 0.025)],
    ['under pressure', 'relaxed', conditionEffect(base, (s) => s.pressure === 'some', (s) => s.pressure === 'none', 0.025)],
  ];
  const known = conditions.filter((c) => c[2]);
  say('Conditions', !known.length ? `Needs ${MIN_AREA} shots each way, for example ${MIN_AREA} fresh and ${MIN_AREA} tired.`
    : known.map(([a, b, e]) => e.clear ? `Your make rate is ${Math.round(Math.abs(e.change) * 100)} percentage points ${e.change < 0 ? 'lower' : 'higher'} when ${a} than when ${b}. ` : `No clear change when ${a} compared with ${b}. `).join('') + 'Compared within the same shot type, so distance is not to blame.');
  if (conditions[0][2]?.clear && conditions[0][2].change < 0) tries.push({ key: 'fatigue', source: 'fatigue', strength: 'Strongest: a meta-analysis agrees with your own data.',
    text: 'Your shooting drops when you are tired. Do form work early in the session, then finish with a short set while tired and track that rate on its own.' });

  const pattern = missPattern(base);
  say('Miss pattern', !pattern ? `Needs ${MIN_AREA} misses with a direction marked.`
    : pattern.clear ? `${pattern.k} of ${pattern.n} misses went ${pattern.dir}, more than an even spread would give. ${['short', 'long'].includes(pattern.dir) ? 'That points to distance control.' : 'That points to aim or alignment.'}`
      : `No direction stands out across ${pattern.n} misses.`);

  const pooled = new Set(shots.map((s) => s.type)).size > 1;
  const testable = rows.filter((r) => r.testable), found = testable.filter((r) => r.verdict === 'differs').sort((a, b) => Math.abs(b.g) - Math.abs(a.g))[0];
  say('Your form', !shots.length ? 'Needs filmed shots. Quick logs record where and when you make shots, not how.' : pooled ? 'Choose one shot type or court area above. Form changes with distance, so mixing them would mislead.'
    : !testable.length ? `Needs ${MIN_PER_GROUP} makes and ${MIN_PER_GROUP} misses of this shot.`
      : found ? [`On your makes, you ${seen(found.def.key, mean(found.makes) > mean(found.misses))}. `, h('span', { class: 'muted' }, `${found.def.label}: ${fmt(found.def, mean(found.makes))} on makes, ${fmt(found.def, mean(found.misses))} on misses.`)]
        : 'Your form looks the same on makes and misses. The cause is more likely something this app cannot see, such as aim, or chance.');
  if (!pooled && shots.length) {
    const typical = TYPICAL[shots[0].type], knee = rows.find((r) => r.def.key === 'kneeDip'), arc = rows.find((r) => r.def.key === 'releaseAngle');
    const has = (r) => r && r.makes.length >= MIN_PER_GROUP;
    if (has(knee) || has(arc)) items.push(h('p', { class: 'muted' },
      has(knee) ? `Your makes average ${fmt(knee.def, mean(knee.makes))} at the knee; ten professionals averaged ${typical.knee[0]}° ± ${typical.knee[1]}. ` : '',
      has(arc) ? `Your makes leave at ${fmt(arc.def, mean(arc.makes))}; study averages run from about 51° to 61°. ` : '',
      'These show what is typical, not a target. Source: ', link('pros'), '.'));
  }
  if (!pooled && found) tries.push({ key: found.def.key, higher: mean(found.makes) > mean(found.misses), ...formAdvice(found.def.key, mean(found.makes) > mean(found.misses)) });
  if (pattern?.clear) tries.push({ key: 'miss', strength: 'Weak: reasoning, not a research finding.',
    text: { short: 'Aim for the back of the rim, and let your legs supply the extra distance.', long: 'Keep the same rhythm but soften the finish, aiming just over the front of the rim.',
      left: 'Check that your feet and shooting elbow line up with the rim, then hold your follow-through at it.', right: 'Check that your feet and shooting elbow line up with the rim, then hold your follow-through at it.' }[pattern.dir] });

  const [first] = tries, f = store.focus;
  const box = h('div', { class: 'try' }, h('h3', {}, 'One thing to try'));
  if (first) {
    const status = h('span', { class: 'muted', role: 'status' });
    const working = f?.key === first.key && f.type === filters.type && f.zone === filters.zone;
    box.append(h('p', {}, first.text),
      h('p', { class: 'muted' }, `Evidence: ${first.strength} `, first.source ? link(first.source) : null),
      working ? '' : h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
        try { await store.save({ id: 'focus', kind: 'focus', key: first.key, text: first.text, type: filters.type, zone: filters.zone, view: filters.view, hand: filters.hand, since: Date.now() }); }
        catch { status.textContent = 'Could not save.'; }
      } }, f ? 'Work on this instead' : 'Work on this'), status));
  } else box.append(h('p', {}, 'Nothing stands out clearly enough to change. Keep logging shots.'));
  items.unshift(box, ...(f ? [focusCheck(f)] : []));
  return h('div', { class: 'card' }, h('h2', {}, 'Your feedback'), items);
}

// Did the thing you are working on help? Compares shots filmed before and after you started.
function focusCheck(f) {
  const same = store.shots.filter((s) => (f.type === 'all' || s.type === f.type) && (f.zone === 'all' || s.zone === f.zone) && (f.hand === 'all' || s.hand === f.hand));
  const after = same.filter((s) => s.order >= f.since), before = same.filter((s) => s.order < f.since);
  const change = conditionEffect(same, (s) => s.order >= f.since, (s) => s.order < f.since);
  const def = METRICS[f.view].find((d) => d.key === f.key);
  const value = (list) => { const v = list.filter((s) => s.view === f.view).map((s) => s.metrics[f.key]).filter(Number.isFinite); return v.length ? fmt(def, mean(v)) : '–'; };
  const rate = (list) => list.length ? `${list.filter((s) => s.result === 'make').length}/${list.length}` : '–';
  return h('div', { class: 'metric' }, h('h3', {}, 'Is it helping?'), h('p', {}, 'Working on: ' + f.text),
    h('p', {}, `Made ${rate(before)} before, ${rate(after)} since.` + (def ? ` ${def.label}: ${value(before)} before, ${value(after)} since.` : '')),
    h('p', { class: 'muted' }, !change ? `Film at least ${MIN_AREA} more shots after starting to judge this.`
      : change.clear ? `Your make rate is clearly ${change.change > 0 ? 'up' : 'down'}. Practice alone could also explain it.` : 'No clear change in make rate yet.'),
    h('button', { onclick: () => store.remove('focus').catch(() => {}) }, 'Stop working on this'));
}

// ---------- court tab ----------
const court = { by: 'rate', type: 'all', zone: null };
const AREA_VERDICT = { strong: 'Strong', weak: 'Struggling', even: 'Similar', alone: 'Nothing to compare yet', need: `Under ${MIN_AREA} shots` };

function renderCourt() {
  const root = $('view-court');
  const all = sortShots(), placed = all.filter((s) => s.zone), unplaced = all.length - placed.length;
  const stats = areaStats(placed, (id) => area(id).points), of = (id) => stats.find((r) => r.zone === id);
  const top = court.by === 'rate' ? 1 : 2; // points per shot: 2.0 is an excellent ceiling
  const worth = (r) => (court.by === 'rate' ? r.rate : r.pps);
  const show = (r) => (court.by === 'rate' ? pct(r.rate) : r.pps.toFixed(2));
  const pick = (id) => { court.zone = court.zone === id ? null : id; renderCourt(); root.querySelector(`[data-area="${id}"]`)?.focus({ preventScroll: true }); };
  const map = courtSvg(h, { scored: true, selected: court.zone, onpick: pick, look: (a) => {
    const r = of(a.id);
    if (!r) return { lines: a.id === 'ft' ? ['FT'] : ['–'], strength: null, name: `${a.label}, no shots yet` };
    return { lines: [show(r), `${r.made}/${r.n}`], strength: r.n >= MIN_AREA ? Math.min(1, worth(r) / top) : null, name: `${a.label}, made ${r.made} of ${r.n}, ${AREA_VERDICT[r.verdict]}` };
  } });
  const toggle = h('div', { class: 'row' }, [['rate', 'Make rate'], ['points', 'Points per shot']].map(([k, label]) =>
    h('button', { class: court.by === k ? 'on' : null, 'aria-pressed': String(court.by === k), onclick: () => { court.by = k; renderCourt(); } }, label)));
  const list = (v) => stats.filter((r) => r.verdict === v).sort((a, b) => (v === 'weak' ? a.pps - b.pps : b.pps - a.pps)).map((r) => `${area(r.zone).label} (${r.pps.toFixed(2)} points per shot)`).join(', ');
  const strong = list('strong'), weak = list('weak'), ready = stats.filter((r) => r.points > 1 && r.n >= MIN_AREA).length;
  const verdict = !ready ? h('p', {}, `Areas are judged once they have ${MIN_AREA} shots.`)
    : strong || weak ? h('div', {}, strong ? h('p', {}, h('strong', {}, 'Most impactful: '), strong) : null, weak ? h('p', {}, h('strong', {}, 'Struggling: '), weak) : null)
      : h('p', {}, 'No area is clearly better or worse than the rest yet. Differences on the map could still be chance.');
  root.replaceChildren(h('div', { class: 'two' },
    h('div', { class: 'card' }, h('h2', {}, 'Your court'), toggle, map,
      h('div', { class: 'scale' }, h('span', {}, court.by === 'rate' ? '0%' : '0', h('i'), court.by === 'rate' ? '100% made' : '2+ points per shot'), h('span', {}, h('i', { class: 'bare' }), `Under ${MIN_AREA} shots`)),
      h('p', { class: 'muted' }, 'Tap an area for its statistics. Seen facing the basket, so left is your left. Not to scale.'),
      verdict,
      unplaced ? h('p', { class: 'warn' }, `${unplaced} saved ${unplaced === 1 ? 'shot has' : 'shots have'} no court spot. Set it in the Shots tab to include ${unplaced === 1 ? 'it' : 'them'}.`) : null),
    h('div', {}, ...(court.zone ? areaDetail(area(court.zone), of(court.zone)) : []),
    stats.length ? h('div', { class: 'card' }, h('h2', {}, 'All areas'), h('p', { class: 'muted' }, 'Per shot is the average points each attempt earns. Strong and Struggling mean clearly different from your other areas.'), h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Area', '', 'Made', 'Rate', 'Per shot', 'Verdict'].map((t, i) => h('th', { class: i > 1 && i < 5 ? 'num' : null }, t)))),
      h('tbody', {}, [...stats].sort((a, b) => b.pps - a.pps).map((r) => h('tr', {}, h('td', {}, area(r.zone).label), h('td', {}, h('span', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${r.rate * 100}%` }))), h('td', { class: 'num' }, `${r.made}/${r.n}`),
        h('td', { class: 'num' }, pct(r.rate)), h('td', { class: 'num' }, r.pps.toFixed(2)), h('td', {}, r.points === 1 ? 'Not ranked' : AREA_VERDICT[r.verdict]))))))) : '')));
}

function areaDetail(a, r) {
  if (!r) return [h('div', { class: 'card' }, h('h2', {}, a.label), h('p', {}, 'No shots saved from here yet.'))];
  const shots = r.shots, misses = shots.filter((s) => s.missDir);
  const half = halves(sortShots()), rate = (list) => `${list.filter((s) => s.result === 'make').length}/${list.length}`;
  const views = ['side', 'front'].map((view) => ({ view, rows: compare(shots, view).filter((x) => x.makes.length + x.misses.length) })).filter((v) => v.rows.length);
  const avg = (def, v) => (v.length ? fmt(def, mean(v)) : '–');
  const sessions = [...new Set(shots.map((s) => s.session))].slice(-6);
  return [h('div', { class: 'card', id: 'area' },
    h('h2', {}, a.label, h('span', { class: `badge ${a.points === 1 ? '' : r.verdict}` }, a.points === 1 ? 'Not ranked' : AREA_VERDICT[r.verdict])),
    h('p', {}, h('strong', {}, `${r.made} of ${r.n} made, ${pct(r.rate)}`), `. Your true rate here is probably between ${pct(r.range[0])} and ${pct(r.range[1])}. Worth ${r.pps.toFixed(2)} points per shot.`),
    misses.length ? h('p', {}, 'Misses: ' + ['short', 'long', 'left', 'right'].map((d) => `${d} ${misses.filter((s) => s.missDir === d).length}`).join(', ')) : h('p', { class: 'muted' }, 'No miss directions marked here.'),
    h('p', {}, 'By session: ' + sessions.map((d) => `${d} ${rate(shots.filter((s) => s.session === d))}`).join(', ')),
    h('div', { class: 'scroll' },
      contextTable('Fatigue', shots, (s) => s.fatigue, { fresh: 'Fresh', moderate: 'Moderate', tired: 'Tired' }),
      contextTable('Pressure', shots, (s) => s.pressure, { none: 'None', some: 'Game-like' }),
      contextTable('Time in session', shots, (s) => half.get(s.id), { early: 'First half', late: 'Second half' })),
    views.map(({ view, rows }) => h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, `Average form (${view} view)`), h('th', { class: 'num' }, 'All'), h('th', { class: 'num' }, 'Makes'), h('th', { class: 'num' }, 'Misses'))),
      h('tbody', {}, rows.map((x) => h('tr', {}, h('td', {}, x.def.label, x.verdict === 'differs' ? h('span', { class: 'badge differs' }, VERDICT.differs) : null),
        h('td', { class: 'num' }, avg(x.def, [...x.makes, ...x.misses])), h('td', { class: 'num' }, avg(x.def, x.makes)), h('td', { class: 'num' }, avg(x.def, x.misses)))))))),
    h('button', { onclick: () => { Object.assign(filters, { zone: a.id, type: 'all', hand: 'all' }); location.hash = '#insights'; } }, 'See full feedback for this area'))];
}

function renderInsights() {
  const root = $('view-insights');
  const select = (key, options) => h('select', { onchange: (e) => { filters[key] = e.target.value; renderInsights(); } },
    Object.entries(options).map(([v, l]) => h('option', { value: v, selected: filters[key] === v }, l)));
  const bar = h('div', { class: 'card fields' },
    h('label', {}, 'Camera view', select('view', { side: 'Side', front: 'Front' })),
    h('label', {}, 'Shot type', select('type', { all: 'All', ...TYPE })),
    h('label', {}, 'Court area', select('zone', { all: 'All', ...AREA_NAMES })),
    h('label', {}, 'Hand', select('hand', { all: 'All', right: 'Right', left: 'Left' })));
  const base = sortShots().filter((s) => (filters.type === 'all' || s.type === filters.type) && (filters.zone === 'all' || s.zone === filters.zone) && (filters.hand === 'all' || s.hand === filters.hand));
  const shots = base.filter((s) => s.view === filters.view);
  const makes = shots.filter((s) => s.result === 'make').length, misses = shots.length - makes;
  if (!base.length) { root.replaceChildren(bar, h('div', { class: 'card' }, 'No saved shots match these filters yet.')); return; }

  const rows = compare(shots, filters.view);
  const flagged = unusual(shots, filters.view);
  const summary = h('div', { class: 'card' },
    h('div', { class: 'tally' }, h('div', {}, h('b', {}, String(makes)), 'filmed makes'), h('div', {}, h('b', {}, String(misses)), 'filmed misses'), h('div', {}, h('b', {}, pct(makes / shots.length)), 'make rate')),
    makes >= MIN_PER_GROUP && misses >= MIN_PER_GROUP
      ? h('p', {}, `With this many shots, only a difference about ${detectableD(makes, misses).toFixed(1)} times your usual shot-to-shot wobble, or bigger, is likely to show. “No clear difference” does not mean there is none.`)
      : h('p', {}, `Comparisons start at ${MIN_PER_GROUP} makes and ${MIN_PER_GROUP} misses. Around 30 of each gives a much more useful picture.`),
    filters.type === 'all' && new Set(shots.map((s) => s.type)).size > 1
      ? h('p', { class: 'warn' }, 'Shot types are pooled. Mechanics and make rate both change with distance, so filter to one shot type before reading differences.') : null);

  let attribution;
  if (!flagged) {
    attribution = h('p', {}, `Needs at least ${MIN_PER_GROUP} makes to define your usual range.`);
  } else {
    const count = (result) => {
      const g = flagged.filter((f) => f.shot.result === result);
      return [g.filter((f) => f.flags.length).length, g.length];
    };
    const [mk, mkn] = count('make'), [ms, msn] = count('miss');
    const list = flagged.filter((f) => f.shot.result === 'miss' && f.flags.length).reverse();
    attribution = h('div', {},
      h('p', {}, h('strong', {}, `${ms} of ${msn} misses`), ` had at least one measure far outside your usual range. For comparison, ${mk} of ${mkn} makes did too.`),
      h('p', { class: 'muted' }, 'Only the gap between those two rates points to mechanics. Misses that look like your makes may come from things this app cannot see: aim, ball spin, grip, or chance.'),
      list.length ? h('details', {}, h('summary', {}, 'Unusual misses'), h('table', {}, h('tbody', {}, list.map((f) => h('tr', {},
        h('td', {}, `${f.shot.session}, ${f.shot.clip}${f.shot.missDir ? ', ' + f.shot.missDir : ''}`),
        h('td', {}, f.flags.map((x) => h('div', {}, `${x.def.label}: ${fmt(x.def, f.shot.metrics[x.def.key])}, ${x.z > 0 ? 'higher' : 'lower'} than usual`))))))))
        : null);
  }

  const mechanics = h('div', { class: 'card' },
    h('h2', {}, 'Makes compared with misses'),
    h('details', {}, h('summary', {}, 'Every measure, with the statistics'), h('p', { class: 'muted' }, h('span', { class: 'key make' }), 'makes  ', h('span', { class: 'key miss' }), 'misses. The bar marks each mean. g is Hedges’ g (misses minus makes); p is corrected across all measures by permutation. This is correlational, and assumes shots are independent.'),
    [...rows].sort((a, b) => (Number.isFinite(b.g) ? Math.abs(b.g) : -1) - (Number.isFinite(a.g) ? Math.abs(a.g) : -1)).map((r) => {
      if (!r.makes.length && !r.misses.length) return null;
      const side = (v) => v.length ? `${fmt(r.def, mean(v))}${v.length > 1 ? ` (SD ${sd(v).toFixed(r.def.dp)})` : ''}, n = ${v.length}` : '–';
      return h('div', { class: 'metric' },
        h('h3', {}, r.def.label, h('span', { class: 'badge ' + r.verdict }, VERDICT[r.verdict])),
        h('p', { class: 'muted' }, `Makes ${side(r.makes)}. Misses ${side(r.misses)}.` + (r.testable ? ` g = ${r.g.toFixed(2)}, p ${r.p < 0.001 ? '< 0.001' : '= ' + r.p.toFixed(3)}` : '')),
        stripPlot(r));
    })));

  const half = halves(base);
  const missDirs = base.filter((s) => s.result === 'miss' && s.missDir);
  const context = h('div', { class: 'card' },
    h('h2', {}, 'Things other than mechanics'),
    h('p', { class: 'muted' }, 'Make rate by condition, using filmed shots from both camera views and quick logs. Overlapping ranges mean the data cannot yet separate the groups.'),
    h('div', { class: 'scroll' },
      contextTable('Fatigue', base, (s) => s.fatigue, { fresh: 'Fresh', moderate: 'Moderate', tired: 'Tired' }),
      contextTable('Pressure', base, (s) => s.pressure, { none: 'None', some: 'Game-like' }),
      contextTable('Shot type', base, (s) => s.type, TYPE),
      contextTable('Time in session', base, (s) => half.get(s.id), { early: 'First half', late: 'Second half' })),
    missDirs.length ? h('p', {}, 'Miss direction: ' + ['short', 'long', 'left', 'right'].map((d) => `${d} ${missDirs.filter((s) => s.missDir === d).length}`).join(', ')) : null);

  if (!shots.length) { root.replaceChildren(bar, feedbackCard(base, shots, rows), context); return; } // quick logs only
  root.replaceChildren(bar, h('div', { class: 'two' }, feedbackCard(base, shots, rows), h('div', {}, summary, h('div', { class: 'card' }, h('h2', {}, 'Was it mechanics?'), attribution), context)), mechanics);
}

// ---------- log tab ----------
let logging = null, logArea = 'ft', logStatusText = '';
const LOG_MAX = 300; // keeps each saved document small
const localDate = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
function logStatus(text) { logStatusText = text; if ($('logStatus')) $('logStatus').textContent = text; }

function changeLog(edit) {
  if (!logging || logging.session !== localDate() || logging.entries.length >= LOG_MAX) {
    logging = { id: `log-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, kind: 'log', session: localDate(), entries: [] };
  }
  logging = { ...logging, entries: edit(logging.entries) };
  pending[logging.id] = logging;
  keepPending(); logStatus('Saving…'); take(raw); refresh(); sendPending();
}

function buildLog() {
  const pick = (id, label, options) => h('label', {}, label, h('select', { id }, Object.entries(options).map(([v, t]) => h('option', { value: v }, t))));
  const now = () => ({ z: logArea, h: $('logHand').value, f: $('logFatigue').value, p: $('logPressure').value, t: Date.now() });
  const add = (entry) => changeLog((list) => [...list, { ...now(), ...entry }]);
  const setMade = h('input', { type: 'number', inputmode: 'numeric', min: 0, max: 200, id: 'setMade' });
  const setTried = h('input', { type: 'number', inputmode: 'numeric', min: 1, max: 200, id: 'setTried' });
  const setNote = h('p', { class: 'warn', role: 'status', hidden: true });
  $('view-log').replaceChildren(h('div', { class: 'two' },
    h('div', { class: 'card' }, h('h2', {}, 'Shot map'), h('div', { id: 'logBoard', class: 'board' }), h('div', { id: 'logCourt' })), h('div', {}, h('div', { class: 'card' },
      h('p', { id: 'logWhere', role: 'status' }),
      h('div', { class: 'tap' }, h('button', { id: 'logMake', class: 'make', onclick: () => add({ r: 1 }) }, icon(MARK.make), 'Make'), h('button', { id: 'logMiss', class: 'miss', onclick: () => add({ r: 0 }) }, icon(MARK.miss), 'Miss')),
      h('div', { class: 'dirs', id: 'logDirs' }, h('span', {}, 'Where did the last miss go?'), ['short', 'long', 'left', 'right'].map((d) => h('button', { 'data-dir': d, onclick: () =>
        changeLog((list) => list.map((e, i) => (i === list.length - 1 ? { ...e, d: e.d === d ? '' : d } : e))) }, d[0].toUpperCase() + d.slice(1)))),
      h('div', { class: 'row' }, h('button', { id: 'logUndo', onclick: () => changeLog((list) => list.slice(0, -1)) }, icon('M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2'), ' Undo last'), h('span', { id: 'logStatus', class: 'muted', role: 'status' }, logStatusText)),
      h('p', { class: 'muted' }, 'If you also film and save a shot, do not log it here too, or it will count twice.')),
    h('div', { class: 'card fields' }, pick('logFatigue', 'Fatigue', { fresh: 'Fresh', moderate: 'Moderate', tired: 'Tired' }),
      pick('logPressure', 'Pressure', { none: 'None', some: 'Timed, contested or game-like' }), pick('logHand', 'Shooting hand', { right: 'Right', left: 'Left' })),
    h('div', { class: 'card' }, h('details', {}, h('summary', {}, 'Add a whole set at once'),
      h('p', { class: 'muted' }, 'Uses the area and conditions chosen above. Order and miss directions are not recorded.'),
      h('div', { class: 'row' }, h('label', {}, 'Made', setMade), h('label', {}, 'Out of', setTried),
        h('button', { onclick: () => {
          const m = Number(setMade.value), n = Number(setTried.value);
          const ok = setMade.value !== '' && Number.isInteger(m) && Number.isInteger(n) && n >= 1 && n <= 200 && m >= 0 && m <= n;
          setNote.hidden = ok;
          if (!ok) { setNote.textContent = 'Enter whole numbers, with made no higher than attempts (up to 200).'; return; }
          add({ n, m }); setMade.value = ''; setTried.value = '';
        } }, 'Add set')), setNote)))));
  $('logHand').value = $('hand').value; $('logFatigue').value = 'fresh'; $('logPressure').value = 'none';
}

function renderLog() {
  if (!$('logCourt')) buildLog(); // built once, so a sync never clears what you are typing
  const mine = logging ? unpackLog(logging) : [], last = logging?.entries.at(-1);
  const tally = (list) => `${list.filter((s) => s.result === 'make').length}/${list.length}`;
  $('logCourt').replaceChildren(courtSvg(h, { selected: logArea,
    onpick: (id) => { logArea = id; renderLog(); $('logCourt').querySelector(`[data-area="${id}"]`).focus({ preventScroll: true }); },
    look: (a) => { const list = mine.filter((s) => s.zone === a.id); return { lines: list.length ? [tally(list)] : a.id === 'ft' ? ['FT'] : [], strength: null, name: `${a.label}${list.length ? `, ${tally(list)} made` : ''}` }; } }));
  const here = mine.filter((s) => s.zone === logArea);
  $('logWhere').replaceChildren(h('strong', {}, area(logArea).label), h('span', {}, here.length ? `${tally(here)} here` : 'No shots here yet'));
  const made = mine.filter((s) => s.result === 'make').length, run = mine.slice(-25);
  $('logBoard').replaceChildren(h('div', {}, h('span', { class: 'chip live' }, 'Logging'), `${mine.length} ${mine.length === 1 ? 'shot' : 'shots'}`),
    h('div', { class: 'score' }, h('span', {}, h('b', {}, String(made).padStart(2, '0')), 'Makes'), h('span', {}, h('b', {}, mine.length ? pct(made / mine.length) : '–'), 'Accuracy')),
    h('div', { class: 'run', 'aria-hidden': 'true' }, Array.from({ length: 25 }, (_, i) => h('i', { class: run[i]?.result }))));
  const missed = last && last.n == null && !last.r;
  $('logDirs').classList.toggle('off', !missed);
  for (const b of $('logDirs').querySelectorAll('button')) { b.disabled = !missed; b.classList.toggle('on', !!missed && last.d === b.dataset.dir); }
  $('logUndo').disabled = !last;
}

// ---------- tabs ----------
for (const b of document.querySelectorAll('[data-goto]')) b.addEventListener('click', () => $(b.dataset.goto).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
function route() {
  const tab = document.body.dataset.tab = ['log', 'shots', 'court', 'insights'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'analyse';
  for (const t of ['analyse', 'log', 'shots', 'court', 'insights']) $('view-' + t).hidden = t !== tab;
  for (const a of document.querySelectorAll('nav a')) { a.classList.toggle('active', a.hash === '#' + tab); a.toggleAttribute('aria-current', a.hash === '#' + tab); }
  if (tab === 'log') renderLog();
  if (tab === 'shots') renderShots();
  if (tab === 'court') renderCourt();
  if (tab === 'insights') renderInsights();
}
function refresh() {
  $('shotCount').textContent = store.shots.length ? `${store.shots.length} ${store.shots.length === 1 ? 'shot' : 'shots'}` : '';
  route();
}
$('spotPicker').open = window.innerWidth > 800; // room for it beside the video controls
window.addEventListener('hashchange', route);
route();

// ---------- opening without signal ----------
if (!window.claude && 'serviceWorker' in navigator) (async () => {
  const say = (...body) => $('offline').replaceChildren(...body);
  try {
    const had = !!navigator.serviceWorker.controller, reg = await navigator.serviceWorker.register('sw.js');
    const offer = (worker) => say('A new version is ready. ', h('button', { onclick: () => { if (live || session?.busy) { say('Finish this session first, then reload.'); return; } navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true }); worker.postMessage('use now'); } }, 'Update'));
    const follow = (worker) => { if (!had) say('Getting ready to work without signal, about 43 MB…');
      worker.addEventListener('statechange', () => { if (worker.state === 'installed' && had) offer(worker); else if (worker.state === 'activated') say('Ready to open without signal.'); else if (worker.state === 'redundant' && !reg.active) say('Not ready to open without signal yet. It will try again next time.'); }); };
    if (reg.waiting && had) offer(reg.waiting); else if (reg.active) say('Ready to open without signal.');
    if (reg.installing) follow(reg.installing);
    reg.addEventListener('updatefound', () => follow(reg.installing));
  } catch (err) { console.warn(err); }
})();
