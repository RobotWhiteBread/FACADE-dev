# FACADE

**Generated video projected onto a physical object so the object changes.**

Projection mapping: calibrate a projector against a real three-dimensional
surface, solve the homography so your rendered content lands exactly on the
geometry, then animate the surface. Done well, a flat wall appears to open, or
a cabinet appears to breathe. The projector becomes a light source for a scene
that is not there.

The engineering is the calibration. The art is knowing what to project.

## Stack
`openFrameworks` or a web stack with Three.js, OpenCV for the calibration
solve, a short-throw projector.

## Milestones
1. Accurate mapping onto a single flat quad with no visible misalignment at the
   edges.
2. Multi-surface mapping onto a real object with corners, with content that
   respects the geometry.

## Stretch
A mapped projection onto a piece of furniture you built, so the thing you made
becomes the screen.

## HOA note
Entirely indoors, so it never comes up.

## Next step
Map a single rectangle onto a wall and get the corners to land exactly. Nothing
else matters until the calibration is pixel-accurate.
