# Shot Lab

A basketball shooting analyser that runs entirely in the browser. It measures shooting form from video or a live camera, counts makes and misses, and compares the two to help show whether misses come from mechanics or something else.

## Run it

There is no build step, but it must be served over HTTP, not opened as a file:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. On a phone the camera needs HTTPS, for example GitHub Pages (Settings > Pages > Deploy from a branch > `main`, `/ (root)`).

## Your data

- Video is processed on the device and never uploaded. A recorded session is kept only while the page is open, unless you tap Save video.
- Shots are saved in that browser only when the app is hosted here, so a phone and a laptop keep separate records. Use Back up now on the Shots tab, and Bring shots back to restore them. A restore never overwrites or repeats a shot.
- After one visit online the app opens without signal. It keeps about 43 MB on the device.

## Files

| File | What it does |
| --- | --- |
| `app.js` | Interface, storage and video processing |
| `analysis.js` | Shot detection, measurements and statistics |
| `live.js`, `tracker-worker.js` | Full-screen live camera mode |
| `flight.js` | Follows the ball to the hoop, works out the arc, and draws the trail |
| `rim.js` | Counts makes and misses from the picture around the hoop |
| `words.js` | Turns the measurements into plain-language feedback |
| `backup.js` | Backup and restore |
| `sw.js`, `stamp.mjs` | Offline copy. Run `node stamp.mjs .` after changing any file, or visitors will not get the update |
| `court.js`, `evidence.js` | Court map; research behind the feedback |
| `vendor/` | MediaPipe Tasks Vision and its models (Apache 2.0) |
| `fonts/` | Barlow Condensed, Inter and JetBrains Mono (SIL Open Font License) |
| `icons/`, `manifest.webmanifest` | Home screen icon and settings |

Measurements are estimates from a single camera and have not been validated against motion capture.
