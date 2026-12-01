# 1 · One rectangle, landing exactly

The first milestone is a single flat quad whose four corners land on four
physical corners with no visible error at the edges. Everything else in FACADE
builds on this.

## What the 3×3 matrix does

A projector is a pinhole: light leaves one point and spreads out through the
image. Any flat surface in front of it, the wall or a cabinet door, relates to
the projector's pixel grid by a **homography**:

```
[x']   [h00 h01 h02] [s]          x' = (h00·s + h01·t + h02) / w
[y'] ~ [h10 h11 h12] [t]    with  y' = (h10·s + h11·t + h12) / w
[w ]   [h20 h21 h22] [1]          w  =  h20·s + h21·t + h22
```

`(s, t)` is a position on the surface (FACADE uses the unit square, `t`
pointing down) and `(x', y')` is the projector pixel that lights it.

- **The top-left 2×2 block** (cyan in the Map tab's matrix card) is the linear
  part: scale, rotation and shear.
- **The right column** (green) is translation: where the surface's origin lands.
- **The bottom row** `(h20, h21)` (amber) is what makes it projective. It makes
  the divisor `w` vary across the surface. Points with larger `w` get pulled
  toward the projector's centre: the far side of a keystoned wall is
  compressed.

The matrix is only defined up to scale (multiply all nine numbers by 2 and the
divisions cancel), so it has **8 degrees of freedom**. Each corner gives two
equations (`x'` and `y'`), so **four corners determine it exactly**.

The line `h20·s + h21·t + h22 = 0` is where `w` is zero. Points on it map to
infinity: it is the surface's vanishing line. The matrix card reports how much
pixel density varies across the face, which is the bottom row's effect in
plain numbers.

## Why affine is not enough

An affine transform is a homography with the bottom row fixed at `[0 0 1]`:
6 degrees of freedom. It **preserves parallel lines and ratios along a line**.
A rectangle seen at an angle keeps neither: its far edge is shorter (a
trapezoid), and equal steps across it become unequal steps in the image. So:

1. **It cannot hit four arbitrary corners.** Six parameters cannot satisfy
   eight equations. Fit three corners and the fourth misses, by many pixels
   for any real keystone.
2. **The "two triangles" hack fails inside the quad.** The usual fix is to
   split the quad along a diagonal and map each triangle affinely. The corners
   now land, but each triangle has its own linear map. Straight lines in the
   content bend where they cross the diagonal, and the texture density jumps
   there. Turn on *Show what affine would do* in the Map tab with the test
   pattern on: the diagonal crease is plain to see, and so are the cell rows
   that no longer line up.
3. **The midpoint is wrong.** The unit test `affine cannot fit a keystone but a
   homography can` checks this: on a projector-below-the-wall trapezoid, the
   true midpoint of the left edge is ~25 px away from where an affine map
   would put it.

## Solving for H

**Four points, exactly** ([homography.js](../src/math/homography.js)
`homographyFrom4`). Fix `h22 = 1` and each correspondence gives

```
h00·s + h01·t + h02 − h20·s·x' − h21·t·x' = x'
h10·s + h11·t + h12 − h20·s·y' − h21·t·y' = y'
```

That is eight linear equations in eight unknowns, solved by Gaussian
elimination with partial pivoting.

**N points, least squares** (`homographyDLT`, the *Direct Linear Transform*).
Stack two rows per point into a `2N×9` matrix `A` with `A·h = 0` and take the
right singular vector with the smallest singular value. Before that, apply
**Hartley normalisation**: translate each point set to its centroid and scale
it so the mean distance is √2. Without it the matrix mixes entries around 1
with entries around 10⁶ (pixel² terms) and the SVD loses half its precision.
The SVD is a one-sided Jacobi SVD written in [linalg.js](../src/math/linalg.js).
It is about 40 lines and has no dependencies.

**With outliers** (`ransacHomography`): repeatedly fit four random points,
count how many others agree within a threshold, keep the best, then refit on
all inliers. The number of iterations adapts to the observed inlier ratio.

**Polishing** (`refineHomography`): Levenberg–Marquardt on the eight free
parameters, minimising the reprojection error in pixels. That is the error you
actually see, not the algebraic error the DLT minimises.

## How it is rendered

The naive approach is to draw two textured triangles. That is the affine trap
above, and the GPU's perspective-correct interpolation cannot save it because a
2D quad has no depth.

FACADE does it **per pixel, in reverse**. The quad is rasterised in projector
space. For every projector pixel the fragment shader multiplies by `H⁻¹` and
divides by `w`, recovering the exact surface coordinate `(s, t)`. Content is
then shaded *at that surface point*. There is no intermediate texture and no
triangle seam. Detail is limited only by the projector's own pixels.

The same pass writes a G-buffer: the 3D position on the surface (from the
quad's 3D frame), the normal, the uv, and the signed distance to the quad's
edges in projector pixels. Every content program reads that G-buffer, so
content does not care whether a pixel came from a quad or from a 3D model.

## Getting the corners pixel-accurate

- **Test pattern (T).** It has a 1-px white border, a coloured inner band,
  numbered cells, 1-px grid lines, diagonals and a centre circle. A corner
  that is off by one pixel shows as a broken border. A wrong corner bends the
  diagonals, which a correct homography keeps straight through the centre.
  The circle only looks round if the surface's 3D frame has the right aspect.
- **Zoom.** Scroll over the output pane, up to 40×. Corners snap to ¼ px
  while dragging.
- **Keyboard nudges.** Select a corner with 1–4, then use the arrows to move
  1 px, Shift+arrows for 10 px and Alt+arrows for 0.1 px. On the physical
  surface a 0.1 px step moves the content by a tenth of a pixel; with a 1 px
  edge feather it also changes how bright the anti-aliased border pixel is.
  That is how sub-pixel alignment becomes visible.
- **The projector draws its own crosshair.** The selected corner gets a
  full-frame 1-px crosshair in the projector output, so you align on the
  object, not on the laptop screen.
- **Undo** with Ctrl+Z. Calibrations save and load as JSON (Ctrl+S), and
  autosave to the browser.

The JSON format is documented by example: *Project → Export homographies*
writes every surface's corners and `H`.
