# Shot Lab

A basketball shooting analyser that runs entirely in the browser. It measures shooting form from video or a live camera, logs makes and misses, and compares the two to help show whether misses come from mechanics or something else.

## Run it

There is no build step, but it must be served over HTTP, not opened as a file:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. On a phone the camera needs HTTPS, for example GitHub Pages (Settings > Pages > Deploy from a branch > `main`, `/ (root)`).

## Your data

- Video is processed on the device. It is never uploaded or saved.
- Shots are saved in that browser only when the app is hosted here, so a phone and a laptop keep separate records. Use Export CSV on the Shots tab to back them up.

## Files

| File | What it does |
| --- | --- |
| `app.js` | Interface, storage and video processing |
| `analysis.js` | Shot detection, measurements and statistics |
| `live.js`, `tracker-worker.js` | Live camera mode |
| `court.js`, `evidence.js` | Court map; research behind the feedback |
| `vendor/` | MediaPipe Tasks Vision and its models (Apache 2.0) |
| `fonts/` | Barlow Condensed, Inter and JetBrains Mono (SIL Open Font License) |
| `icons/`, `manifest.webmanifest` | Home screen icon and settings |

Measurements are estimates from a single camera and have not been validated against motion capture.
