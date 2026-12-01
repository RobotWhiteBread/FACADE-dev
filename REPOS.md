# FACADE: repositories and references

Verified 2026-11-11.

## Projection mapping software

| Repo | What it gives you |
|---|---|
| https://github.com/kr15h/ofxPiMapper | openFrameworks addon for projection mapping, runs on Raspberry Pi and on desktop. Quad and grid-warp surfaces, and crucially an `FboSource` class you subclass to feed it your own generative content |
| https://github.com/mapmapteam/mapmap | Standalone free video mapping application, C++/Qt. Use it to learn the workflow before writing code |

ofxPiMapper is the one to build on, because the `FboSource` extension point is
exactly the seam this project needs: you write a generative source, it handles
the surface geometry and warping.

Note from its README: a keyboard and mouse are required for the mapping
itself, and it has been tested against openFrameworks 0.11.0, so check version
compatibility before you start.

## Frameworks

| Repo | Notes |
|---|---|
| https://github.com/openframeworks/openFrameworks | C++ creative coding. What ofxPiMapper needs |
| https://github.com/mrdoob/three.js | If you would rather do this in a browser. Entirely viable and far easier to iterate |

The browser route is underrated here. A full-screen WebGL canvas with a
manually adjusted homography is a legitimate projection mapping rig, and you
skip the C++ build entirely.

## The calibration math

This is the actual engineering, and it is just linear algebra.

- OpenCV `findHomography` and `getPerspectiveTransform` for mapping a flat
  quad
- OpenCV `calibrateCamera` and `solvePnP` if you want true 3D alignment to a
  known object rather than per-surface warping
- Search terms: "homography", "projective transform four point", "keystone
  correction", "projector camera calibration", "structured light calibration"

A projector is optically a camera running backwards, so camera calibration
mathematics applies directly. That realization makes the literature usable.

## Hardware

- A **short-throw projector** matters more than brightness or resolution for
  indoor work, because you will not have fifteen feet of room
- Lumens requirement depends entirely on ambient light. In a dark room, very
  little is needed
- A tripod or a solid mount. Any projector movement after calibration means
  recalibrating, and it will move if it can

## Reference

- https://projection-mapping.org catalogs tools in this space
- Related: PocketVJ is built on ofxPiMapper and adds phone-accessible control,
  worth looking at for ideas
