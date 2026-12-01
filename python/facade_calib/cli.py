"""facade-calib: camera-assisted calibration with OpenCV.

  patterns  --out DIR --width W --height H        write the pattern sequence as PNGs
  capture   --out DIR --screen-x X --camera N    project full screen + film each pattern
  decode    DIR                                   decode a capture -> DIR/decoded.npz
  planes    DIR --project p.facade.json            find flat faces, write quads into a FACADE project
  procam    DIR1 DIR2 ... --board 9x6 --square 0.025   projector–camera calibration (checkerboard views)
  scan      DIR --calib procam.npz --ply out.ply   triangulate a decoded capture into a point cloud
  selftest                                        synthetic end-to-end check, no hardware
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from . import graycode as gc
from . import geometry as geo


def cmd_patterns(a):
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    plan = gc.make_plan(a.width, a.height, phase={"period": a.period, "steps": a.steps} if a.period else None)
    for i, f in enumerate(plan.frames):
        img = (gc.render_pattern(f, a.width, a.height) * 255).astype(np.uint8)
        cv2.imwrite(str(out / f"pattern_{i:03d}.png"), img)
    (out / "plan.json").write_text(json.dumps({"width": a.width, "height": a.height, "period": a.period, "steps": a.steps, "frames": [f.__dict__ for f in plan.frames]}, indent=1))
    print(f"{len(plan.frames)} patterns -> {out}")


def cmd_capture(a):
    """Project each pattern full screen on the projector display and film it."""
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    plan = gc.make_plan(a.width, a.height, phase={"period": a.period, "steps": a.steps} if a.period else None)
    cam = cv2.VideoCapture(a.camera, cv2.CAP_ANY)
    cam.set(cv2.CAP_PROP_FRAME_WIDTH, a.cam_width); cam.set(cv2.CAP_PROP_FRAME_HEIGHT, a.cam_height)
    cam.set(cv2.CAP_PROP_AUTO_EXPOSURE, 0.25)  # manual on most UVC drivers
    win = "facade-projector"
    cv2.namedWindow(win, cv2.WINDOW_NORMAL)
    cv2.moveWindow(win, a.screen_x, a.screen_y)
    cv2.setWindowProperty(win, cv2.WND_PROP_FULLSCREEN, cv2.WINDOW_FULLSCREEN)
    for i, f in enumerate(plan.frames):
        img = (gc.render_pattern(f, a.width, a.height) * 255).astype(np.uint8)
        cv2.imshow(win, img); cv2.waitKey(1)
        time.sleep(a.settle)
        for _ in range(a.flush):
            cam.grab()  # drop buffered frames that predate the pattern
        ok, frame = cam.read()
        if not ok:
            sys.exit("camera read failed")
        cv2.imwrite(str(out / f"cap_{i:03d}.png"), frame)
        print(f"\r{i + 1}/{len(plan.frames)}", end="", flush=True)
    cv2.destroyWindow(win)
    (out / "plan.json").write_text(json.dumps({"width": a.width, "height": a.height, "period": a.period, "steps": a.steps}))
    print(f"\ncaptured -> {out}")


def load_capture(d: Path):
    meta = json.loads((d / "plan.json").read_text())
    plan = gc.make_plan(meta["width"], meta["height"], phase={"period": meta["period"], "steps": meta["steps"]} if meta.get("period") else None)
    first = cv2.imread(str(d / "cap_000.png"))
    dec = gc.Decoder(plan, first.shape[1], first.shape[0])
    for i, f in enumerate(plan.frames):
        dec.add(f, gc.to_luma(cv2.imread(str(d / f"cap_{i:03d}.png"))))
    return dec.finish(), plan, first


def cmd_decode(a):
    d = Path(a.dir)
    dec, plan, _ = load_capture(d)
    np.savez_compressed(d / "decoded.npz", x=dec.x, y=dec.y, valid=dec.valid, contrast=dec.contrast, width=plan.width, height=plan.height)
    vis = np.zeros((*dec.valid.shape, 3), np.uint8)
    vis[..., 2] = np.nan_to_num(dec.x / plan.width * 255).astype(np.uint8)
    vis[..., 1] = np.nan_to_num(dec.y / plan.height * 255).astype(np.uint8)
    cv2.imwrite(str(d / "decoded.png"), vis)
    print(f"{dec.count} of {dec.valid.size} camera pixels decoded -> {d / 'decoded.npz'}")


def cmd_planes(a):
    d = Path(a.dir)
    dec, plan, _ = load_capture(d)
    planes = geo.find_planes(dec, proj_size=(plan.width, plan.height))
    faces = [p for p in planes if not p["background"]]
    print(f"{len(faces)} faces ({len(planes) - len(faces)} background planes ignored)")
    for i, p in enumerate(faces):
        print(f"  face {i + 1}: {p['points']} pts, corners {np.round(p['proj_quad'], 2).tolist()}")
    if a.project:
        path = Path(a.project)
        proj = json.loads(path.read_text()) if path.exists() else {"output": {"width": plan.width, "height": plan.height}}
        proj["surfaces"] = [{"id": f"cv{i}", "name": f"Face {i + 1}", "type": "quad", "visible": True, "locked": False, "dst": p["proj_quad"].tolist(),
                             "frame": {"origin": [-0.5 + 1.1 * i, 0.8, 0], "u": [1, 0, 0], "v": [0, -0.6, 0]}, "feather": 1, "choke": 0, "rig": None} for i, p in enumerate(faces)]
        path.write_text(json.dumps(proj, indent=2))
        print(f"wrote {len(faces)} surfaces into {path} (load it in FACADE, then Map → Fold → 3D)")


def cmd_procam(a):
    """Moreno & Taubin: checkerboard corners in the camera -> projector via local homographies."""
    cols, rows = map(int, a.board.split("x"))
    objp = np.zeros((cols * rows, 3), np.float32)
    objp[:, :2] = np.mgrid[0:cols, 0:rows].T.reshape(-1, 2) * a.square
    O, C, P = [], [], []
    cam_size = proj_size = None
    for dname in a.dirs:
        d = Path(dname)
        dec, plan, first = load_capture(d)
        gray = cv2.cvtColor(first, cv2.COLOR_BGR2GRAY) if first.ndim == 3 else first
        white = cv2.imread(str(d / "cap_001.png"), cv2.IMREAD_GRAYSCALE)
        ok, corners = cv2.findChessboardCorners(white, (cols, rows))
        if not ok:
            print(f"  {d}: board not found, skipped"); continue
        corners = cv2.cornerSubPix(white, corners, (11, 11), (-1, -1), (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 1e-3))[:, 0, :] + 0.5
        pp = [geo.local_projector_point(dec, c) for c in corners]
        if any(p is None for p in pp):
            print(f"  {d}: some corners not decoded, skipped"); continue
        O.append(objp); C.append(corners); P.append(np.array(pp))
        cam_size, proj_size = gray.shape[::-1], (plan.width, plan.height)
        print(f"  {d}: {len(corners)} corners")
    if len(O) < 3:
        sys.exit("need at least 3 good views")
    cal = geo.calibrate_procam(O, C, P, cam_size, proj_size)
    np.savez(a.out, Kc=cal["camera"]["K"], dc=cal["camera"]["dist"], Kp=cal["projector"]["K"], dp=cal["projector"]["dist"], R=cal["R"], T=cal["T"])
    print(f"camera RMS {cal['camera']['rms']:.3f} px, projector RMS {cal['projector']['rms']:.3f} px, stereo RMS {cal['stereo_rms']:.3f} px -> {a.out}")


def cmd_scan(a):
    d = Path(a.dir)
    dec, plan, first = load_capture(d)
    c = np.load(a.calib)
    cal = {"camera": {"K": c["Kc"], "dist": c["dc"]}, "projector": {"K": c["Kp"], "dist": c["dp"]}, "R": c["R"], "T": c["T"]}
    X, cam = geo.triangulate(dec, cal, stride=a.stride)
    img = cv2.imread(str(d / "cap_001.png"))
    cols = img[(cam[:, 1] - 0.5).astype(int), (cam[:, 0] - 0.5).astype(int)][:, ::-1]
    keep = np.isfinite(X).all(1) & (X[:, 2] > 0) & (X[:, 2] < a.max_depth)
    geo.write_ply(a.ply, X[keep], cols[keep])
    print(f"{keep.sum()} points -> {a.ply}")


def cmd_selftest(a):
    from .synth import PinholeCam, Scene, box_rects, look_at
    Wp, Hp, Wc, Hc = 480, 270, 360, 240
    Kp = np.array([[600, 0, Wp / 2], [0, 600, Hp / 2 + 20], [0, 0, 1.0]])
    Kc = np.array([[420, 0, Wc / 2], [0, 420, Hc / 2], [0, 0, 1.0]])
    proj = PinholeCam(Kp, *look_at([0.35, 0.9, 2.2], [0, 0.2, 0]), Wp, Hp)
    cam = PinholeCam(Kc, *look_at([-0.3, 0.95, 2.0], [0, 0.2, 0]), Wc, Hc)
    scene = Scene(box_rects(), proj, cam)
    plan = gc.make_plan(Wp, Hp, phase={"period": 16, "steps": 6})
    dec = gc.Decoder(plan, Wc, Hc)
    for f in plan.frames:
        dec.add(f, scene.capture(f))
    res = dec.finish()
    m = res.valid & scene.inside
    # truth = the projector pixel each camera pixel actually sampled (centre convention)
    err = np.hypot(res.x[m] - (scene.px[m] + 0.5), res.y[m] - (scene.py[m] + 0.5))
    print(f"decoded {res.count} px, median error {np.median(err):.3f} projector px, 95th {np.percentile(err, 95):.3f}")
    planes = [p for p in geo.find_planes(res, proj_size=(Wp, Hp)) if not p["background"]]
    print(f"{len(planes)} faces found")
    ok = np.median(err) < 0.25 and len(planes) >= 2
    print("selftest", "passed" if ok else "FAILED")
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(prog="facade-calib", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("patterns"); p.add_argument("--out", required=True); p.add_argument("--width", type=int, default=1920); p.add_argument("--height", type=int, default=1080); p.add_argument("--period", type=int, default=16); p.add_argument("--steps", type=int, default=6)
    p = sub.add_parser("capture"); p.add_argument("--out", required=True); p.add_argument("--width", type=int, default=1920); p.add_argument("--height", type=int, default=1080); p.add_argument("--period", type=int, default=16); p.add_argument("--steps", type=int, default=6)
    p.add_argument("--camera", type=int, default=0); p.add_argument("--cam-width", type=int, default=1280); p.add_argument("--cam-height", type=int, default=720)
    p.add_argument("--screen-x", type=int, default=1920, help="x offset of the projector display"); p.add_argument("--screen-y", type=int, default=0)
    p.add_argument("--settle", type=float, default=0.15); p.add_argument("--flush", type=int, default=3)
    p = sub.add_parser("decode"); p.add_argument("dir")
    p = sub.add_parser("planes"); p.add_argument("dir"); p.add_argument("--project")
    p = sub.add_parser("procam"); p.add_argument("dirs", nargs="+"); p.add_argument("--board", default="9x6"); p.add_argument("--square", type=float, default=0.025); p.add_argument("--out", default="procam.npz")
    p = sub.add_parser("scan"); p.add_argument("dir"); p.add_argument("--calib", required=True); p.add_argument("--ply", default="scan.ply"); p.add_argument("--stride", type=int, default=2); p.add_argument("--max-depth", type=float, default=10)
    sub.add_parser("selftest")
    a = ap.parse_args(argv)
    return {"patterns": cmd_patterns, "capture": cmd_capture, "decode": cmd_decode, "planes": cmd_planes, "procam": cmd_procam, "scan": cmd_scan, "selftest": cmd_selftest}[a.cmd](a) or 0


if __name__ == "__main__":
    sys.exit(main())
