# 6 · Camera in the loop

Once a camera is calibrated against the projector, it stops being a
calibration tool and becomes a sensor. FACADE uses it in four ways.

## Radiometric model

Per projector pixel and colour channel, in linear light:

```
C = A + K · P^γ
```

- `C` is what the camera sees.
- `A` is the ambient light plus the projector's black level.
- `K` is the gain: how much light comes back per unit of drive. It includes
  albedo, distance falloff and angle.
- `P` is the drive value we send, and `γ` is the projector's response.

Capturing all-black and all-white frames (averaged over three exposures each,
warped into projector space by the structured-light inverse map, holes
pull-push filled) gives `A` and `K` everywhere.

## 1. Compensation: raw wood as a screen

To make the surface look uniform with gain `g` under desired content `D`,
project `P = D · g / K`. Choosing `g` is the trade-off between brightness and
uniformity:

- *Target percentile* sets `g` to the gain of the k-th darkest pixel.
- Everything brighter is dimmed to match.
- Darker pixels clip, softened by a hue-preserving soft clip.

On the studio's oak at the 8th percentile, the p90/p10 brightness ratio under
a flat field went from **9.5× to 2.4×**.

## 2. Optical subtraction: editing how the real surface looks

If projecting `T / K` makes the surface look like `T`, then any edit of `K`
itself is an appearance you can give the real object. The *Optical
subtraction* program does exactly this:

- **Erase seams.** Thin lines darker than their surroundings in `K` (the gap
  between two boards, a glue line) are filled from either side, so the boards
  read as one slab.
- **Ripple.** `K` is resampled through a moving displacement field, so the
  actual grain seems to flow.
- **Sag.** The shelf's own appearance is shifted down along a beam-like curve
  and shaded, so a rigid board seems to bow. *Limits:* projection can move
  the shelf's apparent texture, not its silhouette. It reads well on the top
  face and the grain, but less well on the front edge against a lit
  background.
- **Camouflage.** Where the camera sees an object, the surrounding grain is
  continued over it. The object's own colour was never measured, so this
  needs closed-loop mode (below).

## 3. Scene awareness: objects without sensors

Every few frames, take the camera frame, warp it into projector space, and
compare it with the *prediction* `A + K · P^γ` for what is being projected
right now. Where they disagree by more than the sensitivity, something is
there that wasn't during calibration. FACADE then:

- builds a mask with hysteresis, opening and closing, and a two-pass chamfer
  distance transform;
- extracts blobs with their centroid and area.

Content gets an object mask and a distance field:

- **Presence** leaves objects dark, casts soft virtual shadows and spreads
  ripples.
- **The material synthesiser** grows frost or moss *around* them.
- **Hidden craft** turns blobs into loads on the shelf beneath them, located
  in 3D through the G-buffer.

Because it predicts rather than differencing against an empty frame, it works
while content is animating. Live cameras lag the projector by a couple of
frames; the loop keeps a short history of what was projected to compare like
with like.

## 4. Closed-loop compensation

The same comparison also gives the *true* gain at every pixel:
`K_true = (C − A) / P`. A per-pixel correction `K_est / K_true` is updated
with a small loop gain and applied in the post stage. This absorbs:

- projector warm-up drift;
- ambient light changing through the day;
- the albedo of anything placed on the surface, which is what lets
  camouflage work on an object whose colour was never captured.

## Limits worth knowing

- The camera sees the surface from *its* viewpoint. Compensation is
  view-independent only for matte surfaces. Satin finishes have a specular
  lobe that moves with the viewer and can't be compensated for everyone at
  once.
- Dynamic range is finite. A knot that reflects a fifth as much as the board
  around it cannot be fully lifted without dimming everything else five-fold.
- Inter-reflections (light bouncing inside a cubby) are not in the model.
  They show up as `A` and `K` being slightly content-dependent in concave
  areas.
