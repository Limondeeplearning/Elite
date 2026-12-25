# Sprint and jump tracker

A web app that measures sprints, vertical jumps and broad jumps from a video. It runs entirely in the browser: clips are never uploaded.

- **Sprint:** time over 10 m, 20 m, 30 m, 40 yd, 60 m, 100 m or any distance, with splits, average speed and top speed.
- **Vertical jump:** height from time in the air. Slow-motion clips are detected and corrected.
- **Broad jump:** toe to heel, using a tape in the shot for scale.

## Trimming and length limits

After you choose a video, pick the part to scan. The original file is not changed. The longest part, in real time, is:

| Test | Limit |
| --- | --- |
| 10 m | 8 s |
| 20 m | 10 s |
| 30 m | 12 s |
| 40 yd | 14 s |
| 60 m | 20 s |
| 100 m | 30 s |
| Vertical or broad jump | 10 s |

Other distances fall in between. If you set "Clip plays at" for a slow-motion video, the limit grows to match. The limits are in `CAPS` and `JUMP_CAP` in `app.js`.

## Put it online with GitHub Pages

1. Upload everything in this folder to a repository, keeping the `vendor` folder. `index.html` must be at the top level.
2. Open **Settings > Pages**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
3. After a minute or two the app is at `https://<your-username>.github.io/<repository>/`.

There is no build step.

## Run it on your computer

Opening `index.html` by double-clicking does not work, because browsers block the app's modules on `file://`. Start a small server in this folder instead:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Live camera recording needs `https://` or `localhost`.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page and styles |
| `app.js` | Interface, video handling, camera, saved results |
| `jump.js` | Finds take-off and landing from free fall |
| `measure.js` | Sprint timing, splits, estimates and distances |
| `pose.js` | Runs the body tracker on each frame |
| `scenes.js` | Drawings on the start screen |
| `vendor/` | MediaPipe Pose Landmarker and its model (Google, Apache 2.0) |

## Saved results

Results are kept in the browser they were saved in. They do not sync between devices, and clearing the browser's site data deletes them. Use **Export CSV** to keep a copy.

`app.js` also contains calls to `window.claude`. They are only used when the app runs as a Claude artifact and do nothing elsewhere.

## Accuracy

On 32 public 60 fps videos of one person's vertical jumps, filmed from the front, the average gap to hand-marked heights was 2.1 cm and the worst was 5.7 cm. Sprint timing has only been tested on simulated runs, and broad jumps have not been tested on real footage. Check against a tape or stopwatch before relying on results.
