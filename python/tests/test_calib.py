import numpy as np
import cv2
import pytest

from facade_calib import graycode as gc
from facade_calib import geometry as geo
from facade_calib.synth import PinholeCam, Scene, box_rects, look_at

WP, HP, WC, HC = 480, 270, 400, 270


@pytest.fixture(scope="module")
def rig():
    Kp = np.array([[620, 0, WP / 2], [0, 620, HP / 2 + 15], [0, 0, 1.0]])
    Kc = np.array([[430, 0, WC / 2], [0, 430, HC / 2], [0, 0, 1.0]])
    proj = PinholeCam(Kp, *look_at([0.35, 0.9, 2.2], [0, 0.2, 0]), WP, HP)
    cam = PinholeCam(Kc, *look_at([-0.3, 0.95, 2.0], [0, 0.2, 0]), WC, HC)
    return proj, cam


def decode(scene, phase=True):
    plan = gc.make_plan(WP, HP, phase={"period": 16, "steps": 6} if phase else None)
    dec = gc.Decoder(plan, scene.cam.w, scene.cam.h)
    for f in plan.frames:
        dec.add(f, scene.capture(f))
    return dec.finish()


def test_gray_roundtrip():
    n = np.arange(5000)
    assert np.array_equal(gc.gray_decode(gc.gray_encode(n)), n)


def test_plan_sizes():
    p = gc.make_plan(1920, 1080, phase={"period": 16, "steps": 6})
    assert len(p.frames) == 2 + 2 * (11 - 3) + 6 + 2 * (11 - 3) + 6


def test_decode_box(rig):
    proj, cam = rig
    scene = Scene(box_rects(), proj, cam)
    res = decode(scene)
    m = res.valid & scene.inside
    assert m.sum() > 20000
    # truth: the projector pixel actually sampled (camera pixels are larger than
    # projector pixels here, so sub-pixel within a projector pixel is not observable)
    tx, ty = scene.px + 0.5, scene.py + 0.5
    err = np.hypot(res.x[m] - tx[m], res.y[m] - ty[m])
    assert np.median(err) < 0.2, np.median(err)
    assert np.percentile(err, 99) < 1.5


def test_planes_and_corners(rig):
    proj, cam = rig
    scene = Scene(box_rects(), proj, cam)
    res = decode(scene)
    planes = [p for p in geo.find_planes(res, proj_size=(WP, HP)) if not p["background"]]
    assert len(planes) >= 2
    # true box corners in projector pixels
    w, h, d = 0.6, 0.4, 0.4
    corners3 = np.array([[x, y, z] for x in (-w / 2, w / 2) for y in (0, h) for z in (-d / 2, d / 2)])
    true2, _ = proj.project(corners3)
    errs = []
    for p in planes:
        for c in p["proj_quad"]:
            errs.append(np.min(np.hypot(*(true2 - c).T)))
    errs = np.array(errs)
    close = errs[errs < 10]
    assert len(close) >= 6
    assert np.sqrt(np.mean(close ** 2)) < 1.5, close


def test_procam_and_triangulation():
    """Calibrate a projector-camera pair from synthetic checkerboard views, then triangulate."""
    rng = np.random.default_rng(1)
    Kc = np.array([[900, 0, 640], [0, 900, 360], [0, 0, 1.0]])
    Kp = np.array([[1500, 0, 960], [0, 1500, 1000], [0, 0, 1.0]])
    R_cp, _ = cv2.Rodrigues(np.array([0.02, -0.25, 0.01]))
    T_cp = np.array([0.32, -0.05, 0.03])
    objp = np.zeros((9 * 6, 3)); objp[:, :2] = np.mgrid[0:9, 0:6].T.reshape(-1, 2) * 0.03
    O, C, P = [], [], []
    for k in range(6):
        rvec = np.array([rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.4), rng.uniform(-0.2, 0.2)])
        tvec = np.array([rng.uniform(-0.1, 0.05), rng.uniform(-0.1, 0.05), rng.uniform(0.8, 1.3)])
        R, _ = cv2.Rodrigues(rvec)
        Xc = objp @ R.T + tvec
        Xp = Xc @ R_cp.T + T_cp
        c = Xc @ Kc.T; c = c[:, :2] / c[:, 2:] + 0.5 + rng.normal(0, 0.1, (len(objp), 2))
        p = Xp @ Kp.T; p = p[:, :2] / p[:, 2:] + 0.5 + rng.normal(0, 0.1, (len(objp), 2))
        O.append(objp.astype(np.float32)); C.append(c); P.append(p)
    cal = geo.calibrate_procam(O, C, P, (1280, 720), (1920, 1080))
    assert cal["stereo_rms"] < 0.5
    assert abs(cal["projector"]["K"][0, 0] - 1500) / 1500 < 0.02
    assert np.linalg.norm(cal["T"].ravel() - T_cp) < 0.01
    # triangulate a synthetic decode
    pts = np.array([[0.0, 0.0, 1.0], [0.1, -0.05, 1.2], [-0.12, 0.08, 0.9]])
    c = pts @ Kc.T; c = c[:, :2] / c[:, 2:]
    p = (pts @ R_cp.T + T_cp) @ Kp.T; p = p[:, :2] / p[:, 2:]
    Pc = cal["camera"]["K"] @ np.hstack([np.eye(3), np.zeros((3, 1))])
    Pp = cal["projector"]["K"] @ np.hstack([cal["R"], cal["T"].reshape(3, 1)])
    X = cv2.triangulatePoints(Pc, Pp, c.T, p.T); X = (X[:3] / X[3]).T
    assert np.max(np.linalg.norm(X - pts, axis=1)) < 0.005


def test_pose_cross_check():
    Kp = np.array([[1650, 0, 975], [0, 1650, 1010], [0, 0, 1.0]])
    R, t = look_at([0.35, 0.55, 2.2], [0, 0.45, 0])
    p3 = np.array([[x, y, z] for x in (-0.45, 0, 0.45) for y in (0, 0.45, 0.9) for z in (0, 0.35)])
    uv = (p3 @ R.T + t) @ Kp.T
    p2 = uv[:, :2] / uv[:, 2:]
    sol = geo.solve_projector_pose(p3, p2 + 0.5, (1920, 1080))
    assert sol["rms"] < 0.05
    assert abs(sol["K"][0, 0] - 1650) < 5
