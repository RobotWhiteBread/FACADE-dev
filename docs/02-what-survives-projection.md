# 2 · What survives projection

Phase 2 asked for three sources to compare, and for an honest account of what
survives the trip onto wood and painted drywall. The three sources:

| Source | Program | What it is for |
| --- | --- | --- |
| Slow organic field | `organic` | Domain-warped noise, evaluated in **world** space so it flows continuously around corners. It forgives calibration error. |
| Hard geometric edges | `geometric` | 1-px lines in world space: a sweeping plane whose intersection with the object is one continuous line, a 3D checker, expanding shells. A calibration error shows as a kink exactly at the seam. |
| Audio-reactive | `audio` | Microphone spectrum mapped onto the object's height, with bass pushing slow shells outward. *Water light* (`caustics`) is the calm version. |

All three are GLSL functions of the surface record (position, normal, uv,
occlusion, edge distance), so they work on a quad, a box or a 3D model.

## Fine detail

- **The projector pixel is the hard floor.** A 1920-px projector filling a
  1.2 m sideboard has 0.6 mm pixels. A 1-px line is visible at arm's length and
  gone at three metres. Design line weights in *projector pixels*, not in
  "screen" pixels. FACADE's line widths use screen-space derivatives, so a
  "1.5 px" line stays 1.5 projector pixels however the surface is keystoned.
- **Keystone spreads the pixels unevenly.** On a steeply angled face the
  projector's pixels are stretched on the far side. The Map tab reports this
  density ratio per surface. Detail that reads on the near edge turns to mush
  on the far edge, so put fine work on the faces most square to the lens.
- **Focus is shared.** A projector has one focal plane. On a 40 cm deep
  object, the faces at the front and back of the volume cannot both be sharp.
  Focus on the important face. Fine detail on the others will be soft, and no
  amount of calibration fixes that.
- **The surface low-passes too.** Grain, pores and paint texture scatter
  light. Raw wood blurs a 1-px line into a 2–3 px glow; satin paint is better;
  matte primer is best.

**Survives:** bold shapes, slow gradients, lines of 2 px or more, motion.
**Does not:** 1-px text, dense hatching, small type on angled faces, anything
that relies on the edge of a sub-millimetre feature.

## Dark values

This is the one people underestimate. **A projector can only add light.** The
darkest a surface can look is however it looks under the room's light plus the
projector's own black-level leak (LCD and DLP both emit a few tenths of a
percent at "black"). Consequences:

- **Black content is not black.** It is "the room". In a dark room on pale
  maple that is a dim beige. The studio models this (`black level`, `room
  light`), and *Black lift* in the Project tab raises blacks inside your
  surfaces to match the leak outside them, so the frame of the projector
  doesn't show as a lighter rectangle on the wall.
- **Contrast is set by the room, not the projector.** Full-on ÷ full-off on
  the surface is often under 50:1 in a lived-in room. Shadows, silhouettes and
  "holes" must be designed in that range. The head-tracked *Hollow* works
  because its "darkness" is relative: the inner walls are lit at 10–90 % and
  the eye reads the gradient as depth.
- **Gamma hides the problem in the darks.** Projectors apply roughly γ 2.2,
  so drive values below ~10 % barely emit light at all. FACADE works in linear
  light and encodes with the projector gamma at the very end (Project →
  Projector gamma). That keeps dark gradients smooth instead of crushed.
- **Never rely on near-black detail.** It will vanish under ambient light.

## Colour on a non-white surface

What the eye sees is (roughly) *surface reflectance × projected light*, per
wavelength.

- **Wood is a colour filter.** Oak reflects about 0.6 of red, 0.45 of green
  and 0.28 of blue; walnut about 0.38, 0.24 and 0.15. Projected white becomes
  warm. Projected blue on walnut comes back at a fifth of its red. Saturated
  blues and cyans die first; reds, oranges and yellows survive. *This is why
  the materials in the synthesiser lean warm, and why frost needs
  compensation to read as ice on walnut.*
- **Grain is a spatially varying filter.** Late-wood bands and knots can
  reflect half as much as the early wood next to them. On raw oak the camera
  measured an 8–12× spread of gain between the 5th and 95th percentile pixels
  (Calibrate → Radiometric). That figure combines grain, falloff and angle.
- **Painted drywall** is close to neutral (about 0.8–0.9) but not uniform.
  Roller texture, patched spots and sheen differences show up under projected
  gradients, and slightly warm "white" paint shifts every colour a little.

What to do about it, in order of effort:

1. **Design for the surface.** Work in the colours the surface returns well.
   Let the grain be part of the image; the *Follow the grain* program goes
   the other way and lights the real grain lines.
2. **Radiometric compensation** (Calibrate → 3). The camera measures each
   projector pixel's gain `K` and ambient `A`, and the post stage projects
   `P = D · gain / K`. That divides the grain out: on the studio sideboard the
   brightness spread under a flat field dropped from 9.5× to 2.4× (p90/p10).
   The price is brightness. Every pixel is dimmed to what the *darkest* chosen
   percentile can reach, and pixels darker than that still clip. The *target
   percentile* slider is that trade-off.
3. **Closed loop** (Sense → Scene awareness). The camera keeps re-measuring
   and nudges a per-pixel correction until what it sees matches the target.
   This absorbs projector warm-up drift and the colour of objects that were
   not there during calibration.

## Rule of thumb

> Design in light, not in pixels: bold, warm, slow, and never dependent on
> black.
