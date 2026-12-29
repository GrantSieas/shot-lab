// Live mode: keep the last few seconds of camera frames, watch for a raised shooting arm,
// then track every kept frame of that shot. The body numbers go out as soon as they are
// known. The ball is followed in a second worker meanwhile, and the camera is watched
// throughout, so a shot taken during the reading is caught up on rather than lost.
import { angle, smooth, findShots } from './analysis.js';
import { eye, judgeEye, shifted } from './rim.js';

const MAX_SIDE = 720, KEEP = 3.5, MAX_CANVASES = 200; // about 230 MB at most
const BEFORE = 1.35, AFTER = 0.6; // seconds around the raised arm that the measures need
const LOOK_EVERY = 0.1; // between shots, ten looks a second are enough and spare the battery
const TOO_FAR = 2.2; // seconds behind the camera beyond which the next shot could not be read whole
const EYE_KEEP = 9, AFTER_RELEASE = 0.2; // seconds of the hoop's view to keep, and when to start judging it
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function tracker() {
  const worker = new Worker(new URL('./tracker-worker.js', import.meta.url));
  const waiting = new Map(); let serial = 0, over = false;
  const failAll = (err) => { for (const w of waiting.values()) w.reject(err); waiting.clear(); };
  worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (w) data.error ? w.reject(new Error(data.error)) : w.resolve(data.result); };
  worker.onerror = (e) => failAll(new Error(e.message || 'Live tracking could not start in this browser.'));
  const ask = (job, extra = {}, transfer = []) => new Promise((resolve, reject) => { if (over) { reject(new Error('stopped')); return; } waiting.set(++serial, { resolve, reject }); worker.postMessage({ id: serial, job, ...extra }, transfer); });
  return { ask, async see(job, canvas) { const image = await createImageBitmap(canvas); return ask(job, { image }, [image]); },
    end() { over = true; worker.terminate(); failAll(new Error('stopped')); } };
}

// setHoop({ x, y, r } in video pixels) turns on counting: onResult(shot, { result, clip }), and
// onHoop('moved' | 'lost' | 'ok', hoop) when the phone has been knocked.
// onPhase('shoot' | 'hold' | 'wait'), onShot(shot) with the body tracked,
// then finishShot(shot) with a ball finder, one shot at a time.
export async function startLive({ video, hand, withBall, onPose, onPhase, onSkip, onShot, finishShot, onResult, onHoop, onError }) {
  const j = hand === 'left' ? { s: 11, e: 13, w: 15 } : { s: 12, e: 14, w: 16 };
  const body = tracker(), balls = withBall ? tracker() : null;
  let ring = [], pool = [], made = 0, stopped = false, armed = false, lastT = -1, lastLook = -1, readingFrom = null, seen = 0, wake = null;
  let finishing = Promise.resolve(), settling = [], hoop = null, views = [], first = null, lost = 0, checked = 0, lastShot = -9;
  const eyeCanvas = document.createElement('canvas');
  const free = (frames) => { if (!stopped) for (const f of frames) if (f.c.width === W && f.c.height === H) pool.push(f.c); };
  const stop = () => { if (stopped) return; stopped = true; body.end(); balls?.end(); ring = []; pool = []; wake?.(); };
  const fail = (err) => { if (!stopped) { stop(); onError(err); } };
  try { await Promise.all([body.ask('start', { model: 'pose' }), balls?.ask('start', { model: 'ball' })]); } catch (err) { stop(); throw err; }

  let W, H, shape = '';
  function fit() { // also when the phone is turned, which swaps the picture's sides
    const s = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    W = Math.round(video.videoWidth * s); H = Math.round(video.videoHeight * s); shape = `${video.videoWidth}x${video.videoHeight}`;
    ring = []; pool = []; made = 0; views = []; first = null; hoop = null;
  }
  fit();
  const spare = () => ring.length && (readingFrom === null || ring[0].t < readingFrom); // not needed by the shot being read

  function capture(now, m) {
    if (stopped) return;
    video.requestVideoFrameCallback(capture);
    if (video.videoWidth && shape !== `${video.videoWidth}x${video.videoHeight}`) fit();
    if (++seen < 5) return; // timestamps settle over the first frames
    const t = m.captureTime != null ? m.captureTime / 1000 : m.mediaTime > 0 ? m.mediaTime : now / 1000;
    if (t < lastT) { free(ring); ring = []; views = []; lastLook = -1; } else if (t - lastT < 0.02) return; // about 30 a second is enough
    lastT = t;
    if (hoop) { views.push({ t, px: eye(eyeCanvas, video, hoop) }); while (views[0].t < t - EYE_KEEP) views.shift(); first ??= views[0].px; }
    while (spare() && ring[0].t < t - KEEP) free([ring.shift()]);
    let c = pool.pop();
    if (!c && made < MAX_CANVASES) { made++; c = document.createElement('canvas'); c.width = W; c.height = H; }
    if (!c && spare()) c = ring.shift().c; // full: reuse the oldest frame
    if (!c) return;
    c.getContext('2d').drawImage(video, 0, 0, W, H);
    ring.push({ t, c, at: performance.now() });
    wake?.();
  }

  // The next frame at or after time t, waiting for the camera if need be.
  async function next(t) {
    for (;;) {
      if (stopped) throw new Error('stopped');
      const f = ring.find((g) => g.t >= t);
      if (f) return f;
      if (lastT < t - KEEP) return null; // the camera clock restarted
      await new Promise((r) => { wake = r; }); wake = null;
    }
  }

  async function watch() {
    try {
      for (;;) {
        const f = await next(lastLook < 0 ? 0 : lastLook + LOOK_EVERY);
        if (!f) { lastLook = -1; continue; }
        lastLook = f.t;
        checkHoop();
        const lm = await body.see('pose', f.c);
        if (stopped) return;
        onPose(lm, W, H, lastT - f.t < 0.4);
        if (!lm) continue;
        const up = lm[j.w].y < lm[0].y && lm[j.w].v > 0.3;
        if (!up) armed = true;
        else if (armed && angle(lm[j.s], lm[j.e], lm[j.w]) > 130) { armed = false; await read(f); }
      }
    } catch (err) { fail(err); }
  }

  async function read(raised) {
    const to = raised.t + AFTER, frames = [], kept = [];
    readingFrom = raised.t - BEFORE;
    onPhase('hold');
    await body.ask('reset');
    for (let t = readingFrom, waiting = false; ;) {
      const f = await next(t);
      if (!f || f.t > to) break;
      if (!waiting && lastT >= to) { waiting = true; onPhase('wait'); }
      ring.splice(ring.indexOf(f), 1);
      kept.push(f);
      frames.push({ t: f.t, lm: await body.see('pose', f.c) });
      if (lastT < f.t) break;
      t = readingFrom = f.t + 1e-6;
    }
    lastLook = Math.max(lastLook, to - LOOK_EVERY); readingFrom = null;
    await body.ask('reset');
    // A slow device drops what it saw meanwhile and is ready at once, rather than chasing it.
    if (lastT - lastLook > TOO_FAR) { free(ring); ring = []; lastLook = lastT; armed = false; }
    // Frames dropped while busy would give a confident but wrong number, so say it was missed.
    const holes = kept.some((f, i) => f.t - (i ? kept[i - 1].t : raised.t - BEFORE) > 0.2);
    const smoothed = smooth(frames), found = holes ? null : findShots(smoothed, hand).at(-1);
    if (!found) { free(kept); onSkip(holes); onPhase('shoot'); return; }
    const width = kept[0].c.width, height = kept[0].c.height;
    const gaps = kept.slice(1).map((f, i) => f.t - kept[i].t).sort((a, b) => a - b);
    const source = stills(kept.map((f) => f.c), width, height);
    const shot = { source, release: found.release, releasedAt: kept[found.release].at,
      data: { frames: smoothed, times: kept.map((_, i) => i), fps: Math.round(10 / gaps[gaps.length >> 1]) / 10 } };
    onShot(shot);
    onPhase('shoot');
    lastShot = Math.max(lastShot, kept[found.release].t);
    settling.push(settle(shot, kept[found.release].t).catch((err) => console.error(err)));
    finishing = finishing.then(async () => {
      await finishShot(shot, balls ? (canvas) => balls.see('ball', canvas) : null);
      await source.pack(frames.map((f) => Math.abs(f.t - frames[shot.release].t) <= 1.3));
      free(kept);
    }).catch(fail);
  }

  // Watch the hoop after a release. A make is certain once the ball is below the net; a miss
  // needs longer, because the ball can still drop in off the rim.
  async function settle(shot, released) {
    let verdict = { result: 'unsure', why: 'hoop not marked' }, clip = [];
    for (const after of [1.3, 2.4, 3.6]) {
      while (!stopped && lastT < released + after && lastT >= released - KEEP) await pause(80);
      if (!hoop) break;
      clip = views.filter((v) => v.t >= released + AFTER_RELEASE && v.t <= released + after);
      const gap = clip.some((v, i) => i && v.t - clip[i - 1].t > 0.2); // pictures lost while busy
      verdict = gap ? { result: 'unsure', why: 'pictures were missed' } : judgeEye(clip);
      if (stopped || verdict.result === 'make' || (verdict.result === 'miss' && after > 2)) break;
    }
    if (lost >= 3) verdict = { result: 'unsure', why: 'the hoop was not in place' };
    onResult(shot, { ...verdict, clip: verdict.result === 'unsure' ? clip.filter((_, i) => i % 2 === 0).map((v) => v.px) : null });
  }

  // Every two seconds between shots: is the hoop still where it was marked?
  function checkHoop() {
    if (!hoop || !first || !views.length || lastT - checked < 2 || lastT - lastShot < 4) return;
    checked = lastT;
    const { match, x, y } = shifted(first, views.at(-1).px), far = Math.hypot(x, y);
    if (match < 0.55) { if (++lost === 3) onHoop('lost', hoop); return; }
    if (far > 0.3) { hoop = { ...hoop, x: hoop.x + x * hoop.r, y: hoop.y + y * hoop.r }; views = []; onHoop('moved', hoop); }
    else if (lost >= 3) onHoop('ok', hoop);
    lost = 0;
  }

  video.requestVideoFrameCallback(capture);
  watch();
  return { stop, setHoop(next) { hoop = next; views = []; first = null; lost = 0; checked = lastT; },
    done: async () => { await Promise.all(settling); await finishing; } };
}

// Frames of one live shot, standing in for a video in the shot card. Packed as JPEG once
// measured, because raw frames would soon fill a phone's memory.
function stills(images, videoWidth, videoHeight) {
  const list = [...images];
  return {
    videoWidth, videoHeight, image: null, stills: list,
    async at(i) { const s = list[i]; if (s) this.image = s instanceof Blob ? await createImageBitmap(s) : s; },
    async pack(wanted) {
      for (let i = 0; i < list.length; i++) {
        list[i] = wanted[i] ? await new Promise((r) => list[i].toBlob(r, 'image/jpeg', 0.8)) : null;
        if (i % 5 === 4) await pause(0);
      }
      this.image = null;
    },
    forget(keep) { list.forEach((_, i) => { if (i !== keep) list[i] = null; }); },
  };
}
