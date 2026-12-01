# 7 · Content that knows what it is projected on

Every program is a GLSL function `vec4 shade(Surf s)` that receives the
surface record for one projector pixel:

| Field | Meaning |
| --- | --- |
| `pos`, `nrm` | world position (m) and normal |
| `uv`, `id`, `part` | surface or part coordinates |
| `ao`, `convex`, `crease`, `edge` | geometry analysis from the projector's view: occlusion, convex edges, creases, distance to the nearest edge |
| `view` | unit vector toward the tracked eye |

They can also read:

- live inputs: audio spectrum, eight sensor channels, the sun, the wind;
- camera maps: gain `K`, ambient `A`, object mask and distance;
- projector-space shadows via `ssShadow`;
- per-part grain directions and beam data.

Parameters declared in JS become uniforms and UI controls automatically
([content/](../src/content/)). Layers stack with normal, add, screen, multiply
or replace blending, and each layer can be limited to particular surfaces.

## Material synthesiser

Type what the object should become ("slowly frost over", "wet slate in the
rain", "smouldering embers", "moss creeping into the recesses", "kintsugi
gold seams"). The prompt is parsed into material weights and a growth
duration; "slowly" means about 45 s and "suddenly" about 3 s.

Each material is a procedural shader conditioned on the real geometry:

| Material | How the geometry drives it |
| --- | --- |
| Frost | nucleates on edges and convex corners, then spreads inward |
| Moss | wins in occluded recesses and on up-facing surfaces |
| Embers | glow in the crevices |
| Wet slate | rivulets run in world −Y (downhill on every face) and the sheen follows the eye |
| Kintsugi | gold runs along the seams between boards |

Materials compete for territory by habitat instead of averaging into mud.
No neural network is needed. For real generative video, see the bridge
below.

## Generative bridge (StreamDiffusion / ControlNet)

`python -m facade_gen.server` receives depth and normal maps rendered from
the projector's own viewpoint, as fast as the backend can answer, and returns
frames. Because the conditioning is in projector space, the generated image
is *already* aligned. Every shadow the model invents honours the real edges.

Backends:

- `mock`: OpenCV-only, so the whole loop can be tested without a GPU.
- `diffusers`: SD 1.5 + ControlNet-depth, img2img on the previous frame for
  temporal coherence, with LCM-LoRA for 4-step sampling.
- `streamdiffusion`: if installed.

The server also blends with the previous frame (projected flicker is
fatiguing) and keeps the projector dark where there is no object. The
`diffusers` backend has been run on an RTX 4060 laptop GPU at about 2 fps
(512×288, four LCM steps, TAESD decoder), driven end to end by the browser
(`node tests/e2e/generative.mjs`). It isn't part of CI because it needs ~3 GB
of model downloads; the mock backend and the protocol are tested on every
push.

## Head-tracked illusions

**Hollow.** For every pixel, the ray from the tracked eye through the
physical point is traced into a virtual cavity behind the face (an analytic
ray–box test). The hit wall is shaded with:

- a light outside the opening;
- the opening's own shadow (where does the light ray cross the face's plane?);
- corner occlusion, a reference grid and an optional floating sphere.

Because each ray starts at the eye, the parallax is right from anywhere, on
every face. *Parallax tiles* ray-march a heightfield of raised tiles the same
way.

Eye sources:

- **Fixed**, or the **mouse**.
- The **studio camera**: orbit the virtual room to "walk around", as in the
  tour.
- **Webcam face tracking** (MediaPipe Face Landmarker, loaded on demand).
  The distance comes from the outer eye-corner span; the position goes
  through the tracking camera's pose; a One-Euro filter removes jitter
  without adding lag.

The illusion is exact for one viewer. Everyone else sees a plausibly
distorted image.

## Calm technology

**Afternoon sun:**

- **Position.** The real sun (NOAA algorithm, about 0.01°) for your latitude
  and longitude and the current or a chosen time.
- **Colour.** Warms toward the horizon.
- **Gobo.** A window gobo and procedural leaf canopy, projected *along the sun
  direction*. That is a parallel projection, as real sun shadows are.
- **Wind and cloud.** The leaves sway with live wind from Open-Meteo, if
  enabled; nothing is sent anywhere unless you turn that on. Clouds dim the
  light and soften it.
- **Self-shadowing.** With a solved pose, the object's own overhangs throw
  shadows into the cubbies via screen-space shadows in projector space.

**Water light**: faint caustics that the room's own sound stirs.

## Hidden craft

For a piece you built, the model carries what no scanner can see:

- half-blind dovetails inside the drawer fronts;
- housing dados for the shelf, dowels joining top to sides, screws in the
  back;
- each board's grain direction.

These parts are rendered from the projector pose into a separate buffer and
drawn as glowing contours that fade with depth below the surface. Grain flows
along every board.

**Shelves are beams.** With loads from objects the camera has found (or
entered by hand), the bending moment `M(x)` comes from superposition of point
loads plus self-weight, and the fibre stress is `σ = M·y / I`. Both are
evaluated per pixel and drawn with iso-stress contours: put books on the
shelf, and the shelf's stress map changes.

## Physical state

**Light spill** binds to a sensor channel. Opening a drawer spills
warm light from the opening, with a flare at the moment the channel crosses
its threshold. Combined with a rig on the drawer part, the projection stays
locked to the moving front.
