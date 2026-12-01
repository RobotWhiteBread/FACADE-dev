# 4 · Calibrating with a camera instead of by hand

## The method

1. **Project a code; film it.** The sequence is black, white, then for each
   axis the Gray-code bit planes from coarse to fine, each followed by its
   inverse. With phase shifting on, N sinusoids of period T are added per
   axis. At 1920×1080 with T = 16 and N = 6 that is 46 frames.
2. **Decode every camera pixel.**
   - *Bit*: was the pixel brighter under the pattern or under its inverse?
     Comparing the pair cancels the surface colour, the ambient light and the
     camera's response curve. No thresholds to tune, which is why it works on
     wood.
   - *Gray, not binary*: adjacent columns differ in one bit, so a camera pixel
     straddling a stripe edge is ambiguous in exactly one bit and can only be
     off by one cell. The decoder counts weak bits and accepts at most one per
     axis.
   - *Phase*: `φ = atan2(Σ Iₖ sin δₖ, Σ Iₖ cos δₖ)` gives the position inside
     one period with sub-pixel resolution. The Gray code (decoded one bit
     finer than the period, for robust unwrapping) says which period. The
     sinusoids are pre-distorted by the projector gamma so the *light* is
     sinusoidal.
   - Result: for each camera pixel, the continuous projector `(x, y)` it sees
     ([graycode.js](../src/math/graycode.js), [graycode.py](../python/facade_calib/graycode.py)).
3. **Use the correspondence.**
   - *Faces, automatically.* Every flat face induces its own camera→projector
     homography. Sequential RANSAC peels them off one at a time. For each
     face the camera image gives a clean outline (its inlier mask), whose
     edges are fitted with lines and intersected. The corners are mapped
     through the face's homography into projector pixels, and corners shared
     by neighbouring faces are snapped together. Planes touching the edge of
     the projector frame on two sides are classed as background (wall, floor).
   - *Click to calibrate.* Any click in the camera image becomes a sub-pixel
     projector coordinate through a local homography fitted to the decoded
     pixels around it. For corners, the fit uses a single face, grown from a
     seed just inside it, because a corner lies on every face that meets
     there and mixing faces is what ruins naive corner picking.
   - *The inverse map* (projector → camera, splatted and pull-push filled),
     which radiometry and the live camera loop use.

The same pipeline exists in Python/OpenCV (`python -m facade_calib capture /
decode / planes`). That side adds full projector–camera calibration (Moreno &
Taubin local homographies around checkerboard corners → `calibrateCamera` ×2 →
`stereoCalibrate`) and triangulation into a point cloud (`scan`), which turns
the projector into a 3D scanner for the piece you are about to map.

## How accurate is it?

Measured in the virtual studio, where the ground truth is known, and in the
unit tests:

| What | Result |
| --- | --- |
| Decoding, phase shift, synthetic plane with blur + noise (JS unit test) | mean error < 0.5 projector px per camera pixel |
| Decoding, Python ray-traced box | median 0.026 px, 95th percentile 0.056 px |
| Auto-detected box corners vs true corners (studio, 1920×1080) | **1.2–1.4 px RMS**, stable across captures (each camera pixel spans ~1.75 projector px on the box) |
| Projector pose from 12 corner clicks in the camera image | fit 0.07–0.16 px; **every model corner within 0.07–0.14 px RMS of truth**; projector centre within 1–2.5 mm; focal length within 0.1 % |

Why is the pose ten times more accurate than the auto-detected corners from
the same data? The corners of a detected face come from its **outline** in the
camera image, so they are limited by camera resolution: one camera pixel is
about 1.75 projector pixels here. The pose clicks are extrapolated along
**face interiors** (a local homography fitted to hundreds of decoded pixels
next to the corner), and a 3D model then ties all the faces together. Where
two detected faces meet there is, in principle, a better edge than the
outline: the camera→camera map H_B⁻¹·H_A of two face homographies is a planar
homology whose fixed line *is* the image of the shared edge. In practice its
position error scales with 1 / (how fast the two faces' maps diverge across
the edge). With the camera close to the projector, as in the studio, that
divergence is small and the line wanders by several pixels from capture to
capture. FACADE therefore lets it replace an outline-fitted edge only when the
two agree to about a camera pixel. In the studio they never do; the gate keeps
results stable (1.24–1.34 px RMS over five captures) instead of occasionally
4 px. The homology pays off when the camera sits well off the projector's
axis.

Real hardware is worse than the studio, in predictable ways:

- **Edges limit the corner-finding**, not the decoding. A face's outline is
  only as sharp as the camera sees it: chamfers, a slightly defocused
  projector, the camera's own resolution. Expect **0.5–1.5 projector px**
  for auto-detected corners on real furniture, best when the camera is close
  and the edges are crisp.
- **The homography of a large flat face** is far better than any single
  corner, because tens of thousands of correspondences average out. Expect
  **0.1–0.3 px** consistency over the interior.
- **Lens distortion** (projector and camera) is assumed small in the browser
  path. Projectors are usually good; cheap webcams are not. The OpenCV
  `procam` path models it.
- **Pose from a 3D model** is limited by the model. A 1 mm modelling error at
  2 m is about 0.7 projector px. A model you built from your own cut list is
  usually better than a photogrammetry scan.

**Careful manual alignment** (zoomed, 0.1 px nudges, test pattern) reaches
**0.3–1 px** at the corners you look at. Its weaknesses are the interior of
large faces, where you have no reference, and time: about 5 minutes per quad,
and it multiplies with every face.

## Is it worth the complexity for one static installation?

Honestly:

- **One flat rectangle: no.** Four corners by hand takes five minutes and
  matches the camera. The camera's corner-finding is limited by the same
  physical edges your eye uses.
- **A box or a few faces: marginal.** The camera wins on speed (seconds
  instead of half an hour) and on consistency between faces. Hand alignment is
  still perfectly viable.
- **Real furniture with recesses, overhangs and drawers: yes.** You calibrate
  a *pose* against a model instead of 20 quads, and the camera makes "click
  the corner" sub-pixel.
- **Anything that will get bumped: yes.** A projector on a shelf in a home
  *will* move. With a fixed camera, recalibration is one button and 10 seconds
  instead of an evening.
- **If you want any of the camera-loop features** (radiometric compensation,
  objects on the surface, closed-loop correction, optical subtraction), the
  camera is already part of the installation. Calibration comes free.

The complexity is real (a camera mount, exposure locking, a dark room for the
capture), but most of it is FACADE's problem, not yours. The browser path needs
no OpenCV, no build and no drivers beyond a UVC webcam.
