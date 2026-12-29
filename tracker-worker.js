// Body and ball tracking off the main thread, so the camera keeps recording while it works.
// A classic worker on purpose: the tracking library loads its engine with importScripts.
const realFetch = self.fetch.bind(self);
self.fetch = (input, init) => String(input?.url ?? input).includes('odml.pa.googleapis.com')
  ? Promise.reject(new Error('usage logging disabled')) : realFetch(input, init);

const wasm = { wasmLoaderPath: new URL('vendor/vision_wasm_internal.js', self.location.href).href, wasmBinaryPath: new URL('vendor/vision_wasm_internal.wasm', self.location.href).href };
const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
let pose = null, ball = null, stamp = 0;

const jobs = {
  async start({ model }) {
    const probe = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1);
    if (!probe?.getContext('webgl2')) throw new Error('This browser cannot track live. On an iPhone, update to the latest iOS and make sure Lockdown Mode is off.');
    const { PoseLandmarker, ObjectDetector } = await import('./vendor/vision_bundle.mjs');
    if (model === 'pose') pose = await PoseLandmarker.createFromOptions(wasm, { baseOptions: { modelAssetBuffer: decode((await import('./vendor/pose_model.js')).default), delegate: 'CPU' }, runningMode: 'VIDEO', numPoses: 1 });
    if (model === 'ball') ball = await ObjectDetector.createFromOptions(wasm, { baseOptions: { modelAssetBuffer: decode((await import('./vendor/ball_model.js')).default), delegate: 'CPU' }, runningMode: 'IMAGE', scoreThreshold: 0.3, maxResults: 4, categoryAllowlist: ['sports ball'] });
  },
  pose({ image }) {
    stamp += 33;
    const lm = pose.detectForVideo(image, stamp).landmarks?.[0];
    return lm ? lm.map((p) => ({ x: p.x * image.width, y: p.y * image.height, // a joint outside the picture is a guess, however sure the tracker is
      v: Math.min(p.visibility ?? 1, p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1 ? 0.4 : 1) })) : null;
  },
  ball: ({ image }) => ball.detect(image).detections.map(({ boundingBox: b, categories: [c] }) => ({ x: b.originX, y: b.originY, w: b.width, h: b.height, p: c.score })),
  // A blank frame makes the tracker forget where the player was.
  reset() { const c = new OffscreenCanvas(64, 64); c.getContext('2d').fillRect(0, 0, 64, 64); stamp += 33; pose.detectForVideo(c, stamp); },
};
self.onmessage = async ({ data }) => {
  try { const result = await jobs[data.job](data); self.postMessage({ id: data.id, result }); }
  catch (err) { self.postMessage({ id: data.id, error: err.message || String(err) }); }
  data.image?.close();
};
