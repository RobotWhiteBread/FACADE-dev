# FACADE Python tools

OpenCV side of FACADE: calibration with real hardware, projector–camera
calibration, 3D scanning, and the generative video bridge.

```bash
cd python
pip install -e ".[test,bridge]"     # numpy, opencv-python, websockets, pytest
python -m facade_calib selftest     # synthetic end-to-end check, no hardware
pytest -q
```

## facade_calib

| Command | What it does |
| --- | --- |
| `patterns --out DIR` | Write the Gray-code + phase-shift sequence as PNGs (for any player) |
| `capture --out DIR --screen-x 1920 --camera 0` | Show each pattern full screen on the projector display and film it |
| `decode DIR` | Per-camera-pixel projector coordinates → `decoded.npz` + a false-colour preview |
| `planes DIR --project my.facade.json` | Find the flat faces (sequential RANSAC on homographies), fit corners, write them as FACADE surfaces |
| `procam DIR1 DIR2 DIR3 … --board 9x6 --square 0.025` | Projector–camera calibration from ≥ 3 captures of a printed checkerboard (Moreno & Taubin local homographies → `calibrateCamera` ×2 → `stereoCalibrate`) |
| `scan DIR --calib procam.npz --ply piece.ply` | Triangulate a capture into a coloured point cloud: the projector as a 3D scanner |

Pixel convention: FACADE uses pixel centres at `i + 0.5`, OpenCV at `i`.
`graycode.to_cv` / `from_cv` convert between them; everything written to
FACADE JSON is in FACADE convention.

## facade_gen

```bash
python -m facade_gen.server --backend mock          # no GPU; tests the loop
pip install -e ".[diffusion]"
python -m facade_gen.server --backend diffusers     # SD 1.5 + ControlNet depth + LCM-LoRA
```

In FACADE: Sense → Generative bridge → Connect, enable *stream*, and add the
*Generative video (bridge)* layer. The browser sends depth and normal maps
rendered from the projector's viewpoint; the server replies with JPEG frames
already aligned to the object. The protocol is documented in
[server.py](facade_gen/server.py).

The mock backend and the protocol are covered by tests on every push. The
`diffusers` backend (SD 1.5 + ControlNet depth + LCM-LoRA + TAESD, fp16) has
been run on an RTX 4060 laptop GPU at about 2 fps for 512×288 frames:

```bash
python -m facade_gen.bench --backend diffusers --frames 12   # synthetic conditioning, prints fps
node ../tests/e2e/generative.mjs --python "$(which python)"  # browser and server, end to end
```

It is not in CI: it needs ~3 GB of models and a CUDA GPU.
