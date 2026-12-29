// Live mode: keep the last few seconds of camera frames, watch for a raised shooting arm,
// then measure every kept frame of that shot, exactly as for an uploaded clip.
import { angle, smooth, findShots } from './analysis.js';

const MAX_SIDE = 720, KEEP = 3.2, BEFORE = 1.5, AFTER = 1.2, MAX_CANVASES = 190; // about 220 MB at most
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startLive({ video, hand, withBall, onPose, onStatus, onShot, onError }) {
  const j = hand === 'left' ? { s: 11, e: 13, w: 15 } : { s: 12, e: 14, w: 16 };
  const worker = new Worker(new URL('./tracker-worker.js', import.meta.url));
  const waiting = new Map(); let serial = 0, stopped = false;
  const failAll = (err) => { for (const w of waiting.values()) w.reject(err); waiting.clear(); };
  worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (w) data.error ? w.reject(new Error(data.error)) : w.resolve(data.result); };
  worker.onerror = (e) => failAll(new Error(e.message || 'Live tracking could not start in this browser.'));
  const ask = (job, extra = {}, transfer = []) => new Promise((resolve, reject) => { waiting.set(++serial, { resolve, reject }); worker.postMessage({ id: serial, job, ...extra }, transfer); });
  const askImage = async (job, canvas) => { const image = await createImageBitmap(canvas); return ask(job, { image }, [image]); };
  const stop = () => { if (stopped) return; stopped = true; worker.terminate(); failAll(new Error('stopped')); ring = []; pool = []; };

  let ring = [], pool = [], made = 0, busy = false, armed = false, raisedAt = null, lastT = -1, seen = 0;
  const free = (frames) => { for (const f of frames) if (f.c) pool.push(f.c); };
  try { await ask('start', { withBall }); } catch (err) { stop(); throw err; }

  const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const W = Math.round(video.videoWidth * scale), H = Math.round(video.videoHeight * scale);

  function capture(now, m) {
    if (stopped) return;
    video.requestVideoFrameCallback(capture);
    if (++seen < 5) return; // timestamps settle over the first frames
    const t = m.captureTime != null ? m.captureTime / 1000 : m.mediaTime > 0 ? m.mediaTime : now / 1000;
    if (t < lastT) { free(ring); ring = []; raisedAt = null; } else if (t - lastT < 0.02) return; // about 30 a second is enough
    lastT = t;
    while (ring.length && ring[0].t < t - KEEP) free([ring.shift()]);
    let c = pool.pop();
    if (!c) { if (made >= MAX_CANVASES) return; made++; c = document.createElement('canvas'); c.width = W; c.height = H; }
    c.getContext('2d').drawImage(video, 0, 0, W, H);
    ring.push({ t, c });
    if (!busy) scan(ring[ring.length - 1]);
  }

  async function scan(frame) {
    busy = true;
    try {
      const lm = await askImage('pose', frame.c);
      if (stopped) return;
      onPose(lm, W, H);
      if (lm) {
        const up = lm[j.w].y < lm[0].y && lm[j.w].v > 0.3;
        if (!up) armed = true;
        else if (armed && raisedAt === null && angle(lm[j.s], lm[j.e], lm[j.w]) > 130) { raisedAt = frame.t; armed = false; onStatus('Shot seen. Hold your finish…'); }
      }
      if (raisedAt !== null && frame.t >= raisedAt + AFTER) await read();
    } catch (err) { if (!stopped) { stop(); onError(err); } }
    busy = false;
  }

  async function read() {
    const from = raisedAt - BEFORE, to = raisedAt + AFTER;
    raisedAt = null;
    const kept = ring.filter((f) => f.t >= from && f.t <= to);
    free(ring.filter((f) => f.t < from));
    ring = ring.filter((f) => f.t > to);
    onStatus('Reading your shot…');
    await ask('reset');
    const frames = [];
    for (const f of kept) frames.push({ t: f.t, lm: await askImage('pose', f.c) });
    const smoothed = smooth(frames), shot = findShots(smoothed, hand).at(-1);
    if (shot) {
      const gaps = kept.slice(1).map((f, i) => f.t - kept[i].t).sort((a, b) => a - b);
      const source = stills(kept.map((f) => f.c), W, H);
      await onShot({ source, release: shot.release, data: { frames: smoothed, times: kept.map((_, i) => i), fps: Math.round(10 / gaps[gaps.length >> 1]) / 10 },
        detectBall: withBall ? (canvas) => askImage('ball', canvas) : null });
      await source.pack(frames.map((f) => Math.abs(f.t - frames[shot.release].t) <= 1.3));
    } else onStatus('That did not look like a full shot, so it was skipped.');
    free(kept);
    await ask('reset');
  }
  video.requestVideoFrameCallback(capture);
  return { stop };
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
