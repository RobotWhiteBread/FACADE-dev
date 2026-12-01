# Hardware

## Projector

- **Short throw beats brightness.** Indoors you rarely have the room for a long
  throw. A throw ratio around 0.5–0.8 lets a 1.2 m piece fill the frame from
  1 m away.
- **Lumens depend on the room, not the object.** In a dark room 1,500 ANSI
  lumens is plenty for a sideboard; with any daylight you need several times
  that. Projection can only add light; it can never make a surface darker than
  it looks under the room's own lighting.
- **Lock it down.** Any movement after calibration means recalibrating, and it
  *will* move if it can. A ceiling mount or a weighted shelf with the feet
  taped is the minimum. Turn off auto-keystone, auto-focus and "eco" dynamic
  brightness; they all change the mapping or the response curve behind your
  back.
- **Native resolution.** Drive the projector at its panel resolution and set
  FACADE's output to match (Project tab). Scaling destroys the 1-px precision.

## Camera (for structured light, radiometry, scene awareness)

Any UVC webcam works. What matters:

- Mount it **near the projector** but not on the lens axis (10–40 cm offset).
  The offset is what gives triangulation its depth sensitivity; too much and
  the camera sees surfaces the projector doesn't light.
- **Manual exposure and white balance.** Auto-exposure fighting the stripe
  patterns is the main source of decoding failures. The Calibrate tab tries to
  lock it; if your camera refuses, keep the room light constant.
- 1280×720 is enough. Resolution beyond the projector's adds little.

## Drawer / door sensors

`drawer_sensor/drawer_sensor.ino` streams `drawer:0.42,fader:0.10,door:1`
lines over USB serial; FACADE reads them with WebSerial (Chrome/Edge). Wire:

| Sensor | Pin | Notes |
| --- | --- | --- |
| Linear Hall sensor (A1324 / DRV5053) | A0 | Magnet on the drawer side, sensor on the carcass. Contactless and invisible |
| Slide or string potentiometer | A1 | For long travel or a knob |
| Reed switch | D2 | Doors: binary, debounced, internal pull-up |

Calibrate the Hall sensor from the Serial Monitor: send `c` with the drawer
closed and `o` fully open.

In FACADE: Sense → set the channel's source to *serial* → Connect serial…;
then Map → select the drawer-front surface → *Rig to a sensor…* → calibrate
the corners with the drawer closed, switch to *edit open* and calibrate them
again with it open. In 3D-model mode the model's drawer part moves along its
rig axis instead and stays exact at every position.
