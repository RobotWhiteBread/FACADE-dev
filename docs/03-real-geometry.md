# 3 · Real geometry: many faces, continuous content, clean edges

## One homography per face

Each flat face of an object is its own quad with its own `H`. A box seen from
the front-right-top is three quads; *Map → + Box (3 faces)* starts you there.
Each face is aligned independently. Drag its corners onto the real corners;
shared corners are just two handles you put in the same place.

## Content that reads as continuous across a corner

If each face draws its content from its own uv square, a stripe running across
the front stops at the corner and restarts at some unrelated place on the
side. To be continuous, **the content has to be defined on the object, not on
the faces.** FACADE gives every quad a **3D frame**: an origin and two edge
vectors in metres, so each projector pixel knows the 3D point it lands on.
Content programs shade that 3D point. Two faces that share an edge in 3D share
the values along it, so a stripe, a noise field or a sweeping plane crosses the
corner unbroken. Corners are where calibration errors show, so this is also
the strictest test of the calibration (`geometric` / `world-grid`).

Where do the frames come from?

- **+ Box** creates frames for a box of given dimensions.
- **Fold → 3D** infers them from the quads you aligned. The projector is a
  pinhole, so for a flat rectangular face `K⁻¹H ≈ [U V O]` up to scale. That
  gives the face's orientation, aspect and position along the projector rays.
  Faces that share a corner share a ray, which fixes their relative scale. One
  measured width makes it metric. If the projector's focal length isn't known,
  Fold estimates it from the rectangles themselves: for a rectangle the two
  edge directions must be perpendicular, so `(K⁻¹h₁)·(K⁻¹h₂) = 0`, which is one
  equation in `f`. See [fold.js](../src/calib/fold.js).
- **A 3D model** ([05-projector-pose.md](05-projector-pose.md)) makes all of
  this exact, including faces that are not rectangles, recesses, bevels and
  overhangs.

## Masks

*Map → + Draw mask* adds a polygon in projector pixels. Click to add points,
double-click to finish, drag points to adjust. A mask can **cut** (keep the
projector dark inside it: the TV screen, the window, the doorway somebody
walks through) or **keep only inside** (a frame for everything else). Masks
are evaluated per pixel as a signed distance to the polygon, so their feather
is exact and resolution-independent. They are rendered once, when they change,
not every frame.

## Edges: where the illusion lives or dies

Light that spills past a physical edge lands on the wall behind, a metre away,
and gives the trick away instantly. Handling it:

1. **Align to the edge, not near it.** Zoom to 10–20× on the corner and use
   0.1 px nudges until the 1-px border of the test pattern just disappears
   over the edge.
2. **Choke** (per surface, in px) pulls the lit area *inside* the geometric
   edge. One or two pixels hides the residual error and the slight projector
   blur. Content still maps correctly; only the lit region shrinks.
3. **Feather** ramps brightness over the last N pixels. A **hard** edge (0–1
   px) is right when the physical edge is crisp and the alignment is good,
   because it keeps the object's silhouette sharp. A **soft** edge (3–8 px)
   is right when the edge is rounded, chamfered or worn, or when the
   alignment is a pixel off, because the eye forgives a soft falloff and is
   ruthless with a bright fringe on the wall. In 3D-model mode the feather is
   measured from the model's silhouette by a jump-flood distance transform,
   so it follows curved and irregular outlines too.
4. **Mind the projector black.** Outside every surface the projector still
   emits its black level, a faint rectangle over the whole frame. In a truly
   dark room it is visible on the wall behind. Either mask the wall with
   something non-reflective, choose a projector with a deep black, or use
   *Black lift* so the inside of your surfaces is never darker than the frame
   around them.
5. **Shadows are edges too.** Anything standing proud of a face (a knob, an
   overhanging top) throws a projector shadow onto it. In 3D-model mode those
   shadows are known (the G-buffer *is* the projector's view), and content can
   avoid putting detail into them.

## Inside corners and inter-reflection

Light projected onto one face of an inside corner bounces onto the other face
and lifts its blacks. That is why the inside of a cubby never looks as dark as
you meant. The geometry pass computes ambient occlusion and crease maps from
the projector's viewpoint, and several programs (material synthesiser, hollow,
sun) darken deep creases on purpose. That partly pre-compensates for the
bounce, and it also reads as real depth.
