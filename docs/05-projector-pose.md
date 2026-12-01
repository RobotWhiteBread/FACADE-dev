# 5 · Projector pose from a 3D model

Per-face homographies work for boxes. Furniture has recessed bays, chamfers,
an overhanging top, drawers set back a few millimetres, and faces that are not
rectangles. Instead of mapping twenty quads, solve **one** thing: where the
projector is and what lens it has. Then render the model from the projector's
point of view.

## A projector is a camera running backwards

A pinhole camera maps a 3D point `X` to a pixel by

```
u ~ K [R | t] X        K = [fx  0 cx]
                           [ 0 fy cy]
                           [ 0  0  1]
```

A projector is the same optics with the light reversed: `u` is the pixel that
lights `X`. So all of camera calibration applies directly.

- `fx, fy` is the focal length in pixels: throw ratio × image width.
- `cx, cy` is the principal point. Projectors almost always have **lens
  shift**: the image sits above the lens axis, so `cy` is near the bottom of
  the frame rather than the middle. A symmetric frustum cannot model this; the
  GL matrix in [pose.js](../src/math/pose.js) `glProjection` puts it off-centre.
- `R, t` is the pose. The projector's position is `−Rᵀt`.

## Solving it

From N ≥ 6 non-coplanar 3D↔2D correspondences ([pose.js](../src/math/pose.js)
`calibrateProjector`):

1. **DLT**: two rows of `A·p = 0` per point, normalised, solved by SVD for the
   3×4 matrix `P`.
2. **RQ decomposition** of the left 3×3 block into upper-triangular `K` times
   rotation `R` (three Givens rotations). Then fix the signs so `K` has a
   positive diagonal, and recover `t = K⁻¹ p₄`.
3. **Levenberg–Marquardt** on `[f, cx, cy, rotation (Rodrigues), t]`,
   minimising the reprojection error in pixels. Square pixels and zero skew
   are enforced, which is right for projectors and removes two degrees of
   freedom the data can't pin down.

4. **RANSAC** over minimal six-point DLT solutions wraps all of this when
   there are eight or more points. One corner clicked on the wrong side of an
   edge can be 100 px off. Least squares would smear that error over every
   other point, and a median-based outlier test fails too, because the
   outlier inflates the median. Consensus doesn't. In the studio, twelve
   plain corner clicks, two of them wrong, still solve to about 0.15 px RMS
   against ground truth, and the two bad clicks are reported.

With only coplanar points (a flat wall), or fewer than six, the lens has to be
known roughly: from the throw ratio and lens shift on the spec sheet. The pose
comes from homography decomposition, and LM then refines the focal length.

## Getting the correspondences

- **Click it in the camera** (needs structured light): pick a model corner
  from the list, click it in the camera image, and the decode turns the click
  into a sub-pixel projector coordinate.
- **Steer a crosshair**: no camera needed. A crosshair is projected; drag it
  or nudge it with the arrows until it sits on the physical corner, then
  press Enter.
- Spread the points out, in depth as well as across. Corners at the front and
  the back of the piece constrain the focal length far better than many points
  on one face.

In the studio, twelve simulated clicks give a fit RMS of 0.07–0.16 px.
Against ground truth, every corner of the model lands within **0.07–0.14 px
RMS** across runs. The projector centre is placed within 1–2.5 mm, and the
focal length is within 0.1 %.

## Rendering from the projector

With the pose solved, FACADE renders the model with the projector's
projection and view matrices into its G-buffer. Every projector pixel now
knows the exact 3D point, normal, part and uv it lands on. The same content
programs that ran on quads now run on the real geometry:

- **Continuity is automatic.** World-space content cannot break at a seam,
  because seams don't exist in world space.
- **Light transport becomes possible.** Screen-space shadows (marching toward
  a virtual light and checking the projector's depth) let the sun's shadow
  fall into a cubby. Ambient occlusion from the projector's view darkens the
  back of a bay. The head-tracked hollow ray-traces from the viewer's eye
  through each face.
- **Moving parts stay exact.** A drawer is a part with a rig (axis and travel)
  bound to a sensor channel. Its transform changes, the G-buffer is rebuilt,
  and the mapping follows the drawer at every position, not just at the two
  you calibrated.
- **Hidden parts** (joinery) can be rendered from the same pose into a
  separate buffer and shown through the surface.

## Your own models

Load OBJ, GLB/glTF or PLY in metres with +Y up. Each mesh becomes a part;
parts named `drawer*` get a default rig. A model you drew from your own cut
list (the stretch goal: furniture you built) is usually more accurate than a
scan. If you only have the physical piece, `python -m facade_calib scan` turns
a projector-camera pair into a point cloud to model from.
