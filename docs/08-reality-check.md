# 8 · Reality check: the studio with real optics

The first version of the virtual studio had perfect optics: a pinhole webcam
with an exact sRGB response, a projector in focus everywhere, no light
bouncing around the room, and camera frames that arrive the instant a pattern
is shown. Every number measured against it was a best case.

The studio now has a **hardware realism** mode (Studio → Parameters → Hardware
realism; `npm run test:e2e -- --realistic`). It adds what a real projector and
a USB webcam bring:

| Effect | Model |
| --- | --- |
| Camera lens distortion | radial, `x_u = x_d (1 + k1 r² + k2 r⁴)`; the scene is rendered with a wider field of view and resampled through the lens |
| Camera response | γ 2.0 instead of sRGB, plus a 2 % sensor black level |
| Vignetting | `cos⁴`-like falloff toward the corners |
| Sensor noise | shot noise (∝ √signal) plus read noise |
| Latency | frames come out of a 2-capture delay line |
| Projector defocus | one focal plane at 2.35 m; blur grows with distance from it |
| Room bounce | every surface receives 5 % of the mean projected light |

## What broke, and what fixed it

Running the whole calibration chain under realism exposed five real problems.
Each was fixed in the rig rather than in the test.

1. **Lens distortion bent the face homographies.** With a distorted camera,
   a flat face's camera→projector map is no longer a homography. Plane
   detection found 3 of the sideboard's 6 faces, and auto-detected corners
   were off by 3–8 px.
   *Fix:* estimate the distortion from the structured-light data itself. In
   undistorted coordinates the largest face must map by a homography, so
   Levenberg–Marquardt chooses k1 and k2 to make that true. The face's
   residual drops from 0.9–1.2 px to 0.32–0.34 px. All plane fitting and
   corner finding then happens in undistorted coordinates. A pinhole camera
   estimates to ≈ 0 and is left alone.
2. **A non-sRGB camera bent every mid-tone prediction.** The radiometric
   model `C = A + K·P` was exact at black and white and wrong in between.
   Compensation and scene awareness both depend on the in-between.
   *Fix:* radiometric capture adds two grey levels and fits the combined
   projector + camera response exponent `C = A + K·P^g`. It measures
   g = 1.067 under realism and 0.999 with ideal optics. Compensation inverts
   it: `P = (D·gain / K)^(1/g)`.
3. **Bounce light broke the model whenever the content changed.** The light
   a pixel gets from the room depends on what is projected *everywhere*, so
   animated content looked like objects appearing.
   *Fix:* two half-frame captures (left half lit, then right half). What
   arrives in the dark half is pure bounce, which gives a per-pixel bounce
   map B. Predictions use `A + B·mean(P) + K·P^g`, and the white-frame gain
   is split into its direct part (K) and its bounce part (B).
4. **Camera lag.** The camera image is a few frames behind the projector.
   *Fix:* the loop estimates the lag by testing which past output best
   predicts the image, and compares each pixel against the best of the
   neighbouring lags. An object disagrees with all of them; a timing error
   disagrees with only some. The loop records what was projected *every*
   render frame, because the camera runs on its own clock and can hand back
   any recent one.
5. **Fractions of a pixel matter at content edges.** With a noisier decode
   and a defocused projector, camera and prediction are misregistered by a
   fraction of a pixel. Under uniform content that's invisible. Under
   animated, textured content it's a large *relative* error at every
   gradient, and the first realistic runs reported false objects everywhere.
   *Fix:* evidence is held (not updated) wherever the projected content is
   changing fast, in time or in space, *relative to its own brightness*.
   The trade-off is honest: objects are found in the smooth parts of the
   content, so busy, high-contrast content makes scene awareness less
   sensitive.

Closed-loop compensation also had a fault that the ideal studio hid. At
silhouettes the quarter-resolution projector→camera map mixes object and
wall, so its "true gain" estimate is meaningless there, and the correction
painted fringes. The loop now skips pixels where that map jumps (depth
discontinuities) and pixels where the projected content isn't locally flat.

## Results

Same suite, same scene, several runs each; ideal optics against hardware
realism:

| | Ideal | Realistic |
| --- | --- | --- |
| Structured light, camera pixels decoded (sideboard) | 467 k | 345 k |
| Lens distortion estimated from the decode | ≈ 0, left off | k1 ≈ 0.029; face residual 0.8–1.2 → 0.34 px |
| Pose from 12 corner clicks, every model corner vs truth | 0.07–0.14 px | **0.37–1.0 px** |
| Pose from plain clicks with mis-clicks | 0.08–0.19 px | 1.0–1.25 px |
| Auto-detected box corners vs truth | 0.9–1.7 px | 2.7–3.9 px typical, up to ~10 px |
| Compensation, flat-field brightness spread p90/p10 | 9.5× → 2.35× | 7.5× → 2.33× |
| Closed loop, unmeasured brown paper vs oak (contrast) | 51 % → 12–22 % | 44–47 % → 27–36 % |
| False objects under animated content | 0 | 0 (lag estimated: 2 frames) |
| Objects placed on the sideboard | found | found |
| Measured response exponent | 0.999 | 1.067 |

The pose path degrades least, because it extrapolates along face interiors
with local fits and is nearly immune to camera lens distortion. That is the
path to use for final precision on furniture. Automatic face and corner
detection degrades most: outlines are where decode noise, defocus and
vignetting all concentrate. Treat its output as a fast first guess to refine
by hand or with a pose.

## Still not modelled

- Geometry-accurate inter-reflection (light from one face of a cubby onto
  the other). The bounce map is per pixel, but it assumes bounce scales with
  the *mean* projected light.
- Rolling shutter, auto-exposure drift, flicker against the projector's
  refresh, projector warm-up drift (the closed loop absorbs that one),
  projector colour crosstalk, and specular surfaces.
- 3D objects placed after calibration. Projector and camera see them from
  different places, so a map measured without them points the camera at the
  wrong spot. The closed loop helps flat objects (paper, a stain, a coaster)
  far more than tall ones; a quick structured-light refresh is the real fix.

These are what to look for on the first evening with real hardware.
