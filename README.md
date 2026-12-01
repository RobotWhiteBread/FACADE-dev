# FACADE

**Generated video projected onto a physical object so the object changes.**

FACADE is a projection-mapping rig that runs in a browser tab. It calibrates
a projector against a real piece of furniture, then projects content that
knows the object's geometry, its surface and what is sitting on it.

**▶ [Live demo](https://robotwhitebread.github.io/FACADE-dev/)**: runs in the
browser and calibrates a virtual room in front of you. Chrome or Edge with a
decent GPU is best.
[![ci](https://github.com/RobotWhiteBread/FACADE-dev/actions/workflows/ci.yml/badge.svg)](https://github.com/RobotWhiteBread/FACADE-dev/actions/workflows/ci.yml)

![The head-tracked hollow: drawer fronts become lit cavities, ray-traced from the viewer's eye](docs/img/tour-06-hollow.jpg)

It comes with a **virtual studio**: a digital twin of the room in which a
virtual projector lights a sideboard and a virtual webcam films it. Every
calibration routine runs against the twin exactly as it would against
hardware. Because the studio knows the ground truth, it can grade them.

```bash
node tools/serve.mjs          # or: python -m http.server 8080
# open http://localhost:8080 — the guided tour calibrates the studio in front of you
```

There is no build step and no framework. Three.js and lil-gui are vendored.
The calibration math (SVD, RQ, Levenberg–Marquardt, DLT, RANSAC, Gray code,
phase shifting, solar position, beam theory) is hand-written, explained, and
unit-tested.

## What it does

| Area | Feature |
| --- | --- |
| **Map** | Quads mapped through true per-pixel homographies, with sub-pixel corner editing (zoom to 40×, 0.1 px nudges), an alignment test pattern, masks, edge feather and choke, undo, and JSON save/load ([docs](docs/01-homography.md)) |
| | Multi-face objects whose world-space content stays continuous around corners. *Fold → 3D* infers each face's 3D frame and the projector's focal length from the quads alone ([docs](docs/03-real-geometry.md)) |
| | **Projector pose from a 3D model**: a projector is a camera running backwards. DLT, RQ and LM solve the lens and pose from ≥ 6 corners, then the model is rendered from the projector's eye, so recesses, bevels and moving drawers land exactly ([docs](docs/05-projector-pose.md)) |
| **Calibrate** | Structured light (Gray code + phase shift) from a webcam. Flat faces are found automatically; any camera click becomes a sub-pixel projector coordinate ([docs](docs/04-structured-light.md)) |
| | Radiometric capture, with compensation that makes raw oak behave like a neutral screen ([docs](docs/06-camera-in-the-loop.md)) |
| | Python/OpenCV tools: capture, decode, plane fitting, full projector–camera calibration, 3D scanning ([python/](python/README.md)) |
| **Content** | 18 programs over a deferred G-buffer: every pixel knows its 3D point, normal, occlusion, creases and edge distance ([docs](docs/07-content.md)) |
| | **Material synthesiser**: frost grows from the real edges, moss gathers in the recesses, embers sit in the crevices, rivulets run downhill. No neural net |
| | **Generative bridge**: depth and normals from the projector's viewpoint go to StreamDiffusion / ControlNet, and the frames come back already aligned |
| | **Head-tracked trompe-l'œil**: hollow cavities and raised tiles ray-traced from the viewer's eye (MediaPipe face tracking, mouse, or the studio camera) |
| | **Calm light**: the real sun's angle for your location, leaves swaying with live wind, caustics the room's sound stirs |
| | **Hidden craft**: X-ray of the dovetails, dados and dowels inside the piece; grain flow; live beam stress in a shelf under the books placed on it |
| | **Optical subtraction**: erase the seams between boards, make the grain ripple, make a shelf appear to sag, hide an object |
| **Sense** | Scene awareness with no sensors in the furniture: the camera finds objects by comparing what it sees with what the projection predicts. Closed-loop compensation |
| | Eight sensor channels (WebSerial Arduino sketch for a Hall-effect drawer sensor, WebMIDI, keys) drive content and rigged parts, so the mapping follows a sliding drawer ([hardware/](hardware/README.md)) |

## Measured accuracy

From the end-to-end suite (`npm run test:e2e`, headless Chrome, graded
against the studio's ground truth). It runs twice: once with ideal optics,
once with **hardware realism** (lens distortion, a non-sRGB sensor,
vignetting, noise, 2-frame camera latency, projector defocus, room bounce;
see [docs/08](docs/08-reality-check.md)).

| | Ideal optics | Hardware realism |
| --- | --- | --- |
| Projector pose from 12 corner clicks: every model corner vs truth | **0.07–0.14 px** RMS | **0.37–1.0 px** RMS |
| Same from plain clicks, some wrong (RANSAC rejects them) | 0.08–0.19 px | 1.0–1.25 px |
| Auto-detected box corners vs truth | 0.9–1.7 px | 2.7–3.9 px typical (a first guess, not final) |
| Camera lens distortion, estimated from the decode alone | ≈ 0, left off | face residual 0.8–1.2 → 0.34 px |
| Radiometric compensation on figured oak (flat field, p90/p10) | 9.5× → 2.35× | 7.5× → 2.33× |
| Closed loop: unmeasured brown paper vs the oak around it | contrast 51 % → 12–22 % | 44–47 % → 27–36 % |
| Objects placed on the sideboard / false objects under moving content | found / 0 | found / 0 |
| Generative bridge (SD 1.5 + ControlNet-depth + LCM + TAESD, RTX 4060 laptop) | 2.4 fps at 512×288 | — |

Real hardware adds what the realism model doesn't have: geometry-accurate
inter-reflection, auto-exposure drift, rolling shutter and specular finishes.
[docs/04](docs/04-structured-light.md) compares all of this honestly with
careful manual alignment, and says when the camera is (and isn't) worth it.

## Tour

|  |  |
| --- | --- |
| ![Structured light](docs/img/tour-01-structured-light.jpg) Gray-code and phase-shift capture of an uncalibrated sideboard | ![Faces found](docs/img/tour-02-faces.jpg) Faces found by sequential RANSAC on homographies |
| ![Frost](docs/img/tour-05-material.jpg) "slowly frost over": frost nucleates on the real edges | ![Sun](docs/img/tour-07-sun.jpg) Afternoon sun through leaves at the true solar angle |
| ![X-ray](docs/img/tour-08-xray.jpg) Joinery X-ray and shelf stress under the books the camera found | ![Drawer](docs/img/tour-12-drawer.jpg) A sensor-driven drawer: the mapping stays locked as it slides |
| ![Generative](docs/img/generative-diffusers.jpg) Real diffusion (SD 1.5 + ControlNet-depth on an RTX 4060), conditioned on depth from the projector's viewpoint: "weathered driftwood" lands on the actual planks and bay | ![Presence](docs/img/tour-09-presence.jpg) Scene awareness with no sensors: the mug and books are found by the camera, left dark, and given virtual shadows |

## Using it with a real projector

1. Connect the projector as a second display. **Project → Open projector
   window**, drag it onto the projector and double-click for full screen.
   Set the output resolution to the projector's native one.
2. **By hand:** Map → + Quad, turn on the test pattern (T), and drag or nudge
   the corners onto the object.
3. **With a camera:** Calibrate → Camera → pick the webcam. Then *Capture*
   (structured light), and either *Detect faces* (boxes, panels) or pose
   calibration against a 3D model (furniture): load OBJ/GLB/PLY in metres,
   click six or more corners in the camera image, *Solve pose*.
4. Optional: *Capture K / A* for radiometric compensation; Sense → scene
   awareness.
5. Content → add layers. Ctrl+S saves the whole calibration as JSON.

WebGL2 is required. Camera, microphone and WebSerial need `localhost` or
HTTPS. WebSerial and WebMIDI are Chrome/Edge features.

## Repository

```text
index.html, output.html   operator UI and projector window
src/math/                 linear algebra, homography, pose, structured light, sun, beams (pure, unit-tested)
src/gl/                   the deferred projection pipeline and shared GLSL
src/content/              18 content programs
src/calib/                structured light, fold-to-3D, radiometry, camera loop
src/sim/                  virtual studio and procedural furniture (with its joinery)
src/io/                   cameras, audio, head tracking, sensors, weather, bridge, projector window
src/ui/                   operator interface
python/                   OpenCV calibration tools and the generative bridge server
hardware/                 Arduino drawer/door sensor
docs/                     derivations and design notes
tests/                    node unit tests, headless-Chrome end-to-end suite
```

```bash
npm test                        # math unit tests (node --test)
npm run test:e2e                # boots the app in headless Chrome, runs the whole calibration chain
cd python && pytest -q          # Python tools + bridge
```

## The brief

The project started from [a brief](BUILD_PROMPT.md) in four phases and a
handful of stretch ideas. Where each landed:

- [x] **Milestone 1:** one quad, pixel-accurate at the edges. True homography,
  test pattern, JSON calibrations, keyboard nudges, the math explained
  ([docs/01](docs/01-homography.md)).
- [x] **Phase 2:** organic, hard-edged and audio-reactive sources rendered
  through the calibration, plus what survives projection on wood and drywall
  ([docs/02](docs/02-what-survives-projection.md)).
- [x] **Milestone 2:** multiple faces of a real object with corners; content
  continuous across them; masks; edge handling ([docs/03](docs/03-real-geometry.md)).
- [x] **Phase 4:** structured-light calibration with an accuracy and
  worth-it verdict ([docs/04](docs/04-structured-light.md)).
- [x] **Stretch:** a mapped piece of furniture, with its own joinery, rigged
  drawers and projector pose ([docs/05](docs/05-projector-pose.md)).
- [x] **Beyond:** radiometric compensation on raw wood; head-tracked
  perspective; state-aware moving parts; calm sunlight; geometry-conditioned
  generative video; sensorless scene awareness; optical subtraction; 3D
  model as the calibration target; exposing hidden craft.

[REPOS.md](REPOS.md) lists the references the brief started from.

## Licence

MIT. Third-party code in `vendor/`: three.js (MIT) and lil-gui (MIT).
MediaPipe Tasks Vision (Apache-2.0) is fetched from a CDN only when webcam
face tracking is switched on.
