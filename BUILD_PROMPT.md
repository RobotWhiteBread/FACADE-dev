# FACADE: build prompts

---

## Phase 1: one rectangle, landing exactly

```
I want to do projection mapping: generated video aligned onto real physical
surfaces. Nothing matters until the calibration is pixel-accurate, so phase
one is one quad.

Build me a browser-based mapping rig: a full-screen WebGL canvas with
Three.js, displaying a test pattern through a homography I can adjust by
dragging four corner handles.

Requirements:
- The four corners map to arbitrary screen positions, computed as a true
  projective transform, not a scale and skew. Explain why an affine transform
  is insufficient
- A test pattern designed for alignment: a grid with a distinct border and
  numbered cells, so I can see sub-pixel misalignment at the edges
- Save and load calibrations as JSON, since I will recalibrate often
- Keyboard nudge for fine adjustment, because dragging is not precise enough

Explain the homography math as you implement it. I want to understand what
the 3x3 matrix is doing.
```

## Phase 2: generative content on the surface

```
Replace the test pattern with generative content rendered to a texture, then
projected through the calibrated homography.

Give me three sources to compare, each as a shader: a slow-moving organic
field, something with hard geometric edges that will reveal any calibration
error, and something that responds to audio input.

Then tell me which visual qualities survive projection and which do not.
Specifically: what happens to fine detail, to dark values, and to color on a
non-white surface, since I will be projecting onto wood and painted drywall
rather than a screen.
```

## Phase 3: real geometry

```
Extend to multiple surfaces on an actual three-dimensional object, with
corners and faces at different angles to the projector.

Each surface needs its own homography, and the content must respect the
object's geometry so a continuous pattern reads as continuous across a corner
rather than breaking at the seam.

Add a mask layer so I can cut out areas the projector should leave dark, and
explain how to handle the edges where a surface ends, since bleed past a
physical edge is the thing that breaks the illusion.
```

## Phase 4: calibrate with a camera instead of by hand

```
Replace manual corner dragging with camera-assisted calibration: project a
structured light pattern, capture it with a webcam, and solve for the
projector-to-surface mapping automatically with OpenCV.

Explain the method, tell me how accurate I should expect it to be compared to
careful manual alignment, and be honest about whether it is worth the
complexity for a single static installation.
```
