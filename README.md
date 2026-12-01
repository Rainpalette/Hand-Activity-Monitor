# Hand Activity Monitor

Track a person's hands through a webcam and tell whether they are actually busy.
Everything runs locally in the browser — camera frames never leave the machine.

React + TypeScript + MediaPipe. The app lives in [`web/`](web/).

## Key features

- **Hand motion tracking.** MediaPipe gives 21 landmarks per hand; per-frame displacement
  is normalized by palm size, so the reading means the same thing whether your hand is
  30cm or 1m from the camera.
- **Motion breakdown.** A rigid transform fitted from the 6 palm landmarks splits movement
  into *hand travel* (the whole hand moved) and *finger motion* (fingers moved on their own).
  Each has its own threshold, which is what lets it catch "only the thumb is moving".
- **Phone detection.** An object detector finds a phone and checks it against the hand
  position, so only a phone actually **held** counts. This closes the biggest hole in the
  premise: scrolling a phone moves your hand too.
- **Self-calibrating thresholds.** Twelve seconds, two steps — hold still, then work
  normally — and the app measures your camera's noise floor and your working level, then
  puts the threshold between them. It **refuses to give a verdict before calibration**,
  because fixed thresholds are meaningless across cameras and lighting.
- **Calibration log with export.** Every calibration (failures included) is archived in the
  browser and can be exported as JSON or CSV, so you can compare runs across conditions.
- **Tuned for stability.** One Euro filtering on the landmarks, hysteresis plus a minimum
  dwell time on the state, and an exponentially weighted active share — so the verdict does
  not flicker, while "no hand in frame" still updates within ~0.3s.

## Prerequisites

- **Node 20.19+** (Vite 8 requires it; Node 24 is what this was developed on)
- A **webcam**
- Any OS — Windows, macOS or Linux. The only platform-specific commands in this
  README are the two build variants below.
- A current browser — Chrome, Edge or Firefox. `getUserMedia` needs HTTPS, or `localhost`,
  which is why local development works out of the box.
- Network access on first run: two models are fetched from Google's CDN (hand landmarker
  ~7.5MB, object detector 4.6MB) and then cached by the browser. The MediaPipe wasm runtime
  is copied into the project and served locally, so only the models come from the network.

## Run locally

```bash
cd web
npm install
npm run dev
```

Then open <http://localhost:5173>, click **Start camera** and allow access.

**Then press Calibrate once.** Until you do, the badge only says "Calibrate first" and no
verdict is produced — this is deliberate, not a bug. Calibration takes 12 seconds: keep your
hand completely still for the first half, then type or write as you normally would.

| Shortcut | Action |
|---|---|
| space | start / stop |
| `c` | calibrate |
| `r` | reset session stats |
| `h` | toggle the skeleton overlay |

## Development

```bash
npm run check   # typecheck + lint + 57 tests
npm test        # tests only
npm run build   # production build into dist/
```

To deploy under a sub-path (a GitHub Pages project site is `user.github.io/<repo>/`):

```bash
# macOS / Linux
VITE_BASE=/<repo>/ npm run build
```

```powershell
# Windows PowerShell
$env:VITE_BASE="/<repo>/"; npm run build
```

## Using it inside another project

The decision logic in [`web/src/lib/`](web/src/lib) is plain TypeScript with no React and no
DOM access, so it ports as-is. Three things to know before dropping this in:

- **Static assets.** The MediaPipe wasm runtime and the IIFE bundle are copied into
  `public/mediapipe/` by `npm run copy-wasm` (wired to `predev` / `prebuild`), and the phone
  detector runs from `public/phone-worker.js`. Both must end up in the host app's public
  directory, and the copy step must run in the host's build. Every path goes through
  `import.meta.env.BASE_URL`, so a sub-path deploy needs no code changes.
- **Styles are already namespaced.** Every class is prefixed `ham-` and the theme variables
  live on `.ham-app`, not `:root`, so nothing collides with a host's own `.card` / `.panel` /
  `.btn`. `src/index.css` is only the standalone shell — an embedding app does not need it.
- **Browser storage.** Calibration records and settings are kept under the
  `hand-activity.*` localStorage keys.

The worker is a hand-written classic worker on purpose (a module worker has no
`importScripts`, which MediaPipe needs for the wasm glue). The reasons behind that and the
other non-obvious choices are in the file headers under `web/src/lib/` — worth reading before
changing them, since several look arbitrary and are not.

## Known limits

- It only watches hands, so "the hand keeps moving" is not proof of working. Phone use is
  handled; other ways to look busy are not.
- **Writing Chinese characters often reads as idle.** Each character takes a while and the
  pauses between strokes are long, so the motion during those pauses is the same order of
  magnitude as detector jitter. Writing English is fine — many letters, so the hand moves
  constantly. Drag the "threshold position" slider to 0.35 to cover the Chinese case.
- Hand detection occasionally drops a frame even when the hand is in view. That is the
  detector's limit; what the app can control is how it behaves during a dropout.


