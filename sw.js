// Keeps the app on the device, so it opens at a court without signal.
// Each file is stored under its fingerprint and checked before it is used, so an update is
// either complete or not used at all, and unchanged files are never downloaded twice.
const FILES = {
  'analysis.js': 'f2471c221a3ccfc8749f',
  'app.js': '517f5a7db76d0716dc58',
  'backup.js': '9c226d528219352df2c3',
  'court.js': '781ceb2ff6a57c69c5ce',
  'evidence.js': '9a1027b3e85d084b9c59',
  'flight.js': 'f0e96b4ad6ecd223dd8f',
  'fonts/barlow-condensed-800.woff2': 'e8ee3a61435ee260d4ec',
  'fonts/inter.woff2': '547e20084dd8c790810e',
  'fonts/jetbrains-mono.woff2': '71994b58182d2fc513ba',
  'icons/icon-180.png': '850acc270e1e8d4d7dc1',
  'icons/icon-192.png': 'cb3e8fbc10cee0413767',
  'icons/icon-32.png': 'c2f57e81371e813f645e',
  'icons/icon-512.png': '2b3b5293f4c8ff268302',
  'icons/icon.svg': '9feee29a7a18c846e123',
  'index.html': '092480d4ec912331c54f',
  'live.js': '369f17202c0902d39331',
  'manifest.webmanifest': 'be373d1799ada62767dc',
  'rim.js': '7f7e82ed772ceeaccb0d',
  'style.css': '2856a73032b3c3ec5422',
  'tracker-worker.js': 'f08522afff78913a4390',
  'vendor/ball_model.js': '79f54547f34f1d4d96ac',
  'vendor/pose_model.js': 'c90cddfc3167a15a3c28',
  'vendor/vision_bundle.mjs': '841243fae6e875aabc14',
  'vendor/vision_wasm_internal.js': '67b4ad679449712b3711',
  'vendor/vision_wasm_internal.wasm': '19a52123f13011bc1065',
  'words.js': 'c0253661839eea0390c1',
};
const STORE = 'shot-lab', base = new URL('./', self.location.href).href, spot = (path) => `${base}${path}?kept=${FILES[path]}`;

async function keep() {
  const cache = await caches.open(STORE);
  for (const path of Object.keys(FILES)) {
    if (await cache.match(spot(path))) continue;
    const res = await fetch(base + path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    const body = await res.clone().arrayBuffer(), sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!sum.startsWith(FILES[path])) throw new Error(`${path} is not the expected version yet`);
    await cache.put(spot(path), res);
  }
}
self.addEventListener('install', (e) => e.waitUntil(keep()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const cache = await caches.open(STORE), wanted = new Set(Object.keys(FILES).map(spot));
  for (const key of await cache.keys()) if (!wanted.has(key.url)) await cache.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('message', (e) => { if (e.data === 'use now') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url); url.search = url.hash = '';
  if (e.request.method !== 'GET' || !url.href.startsWith(base)) return;
  const path = url.href.slice(base.length) || 'index.html';
  if (FILES[path]) e.respondWith(caches.open(STORE).then((c) => c.match(spot(path))).then((kept) => kept ?? fetch(e.request)));
});
