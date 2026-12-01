"""Planes, corners, projector-camera calibration and triangulation (OpenCV)."""
from __future__ import annotations

import numpy as np
import cv2

from .graycode import Decoded, to_cv, from_cv


def correspondences(dec: Decoded, stride: int = 2, mask: np.ndarray | None = None):
    """Camera points (FACADE coords) and their projector points."""
    ys, xs = np.nonzero(dec.valid[::stride, ::stride] if mask is None else (dec.valid & mask)[::stride, ::stride])
    ys, xs = ys * stride, xs * stride
    cam = np.stack([xs + 0.5, ys + 0.5], 1)
    proj = np.stack([dec.x[ys, xs], dec.y[ys, xs]], 1)
    return cam.astype(np.float64), proj.astype(np.float64)


def find_planes(dec: Decoded, max_planes: int = 6, threshold: float = 1.6, min_fraction: float = 0.03, proj_size=(1920, 1080)):
    """Sequential RANSAC: each flat face induces its own camera→projector homography.

    Returns a list of dicts: {H (cam->proj, FACADE coords), cam_quad, proj_quad, background}.
    """
    cam, proj = correspondences(dec, stride=3)
    remaining = np.arange(len(cam))
    total = len(cam)
    planes = []
    W, Hh = dec.valid.shape[1], dec.valid.shape[0]
    yy, xx = np.mgrid[0:Hh, 0:W]
    for _ in range(max_planes + 3):
        if len(remaining) < total * min_fraction:
            break
        H, inl = cv2.findHomography(to_cv(cam[remaining]), to_cv(proj[remaining]), cv2.RANSAC, threshold, maxIters=3000, confidence=0.999)
        if H is None or inl.sum() < total * min_fraction:
            break
        inl = inl.ravel().astype(bool)
        remaining = remaining[~inl]
        # full-resolution inlier mask in the camera image
        pts = np.stack([xx.ravel(), yy.ravel(), np.ones(xx.size)], 0)
        q = H @ pts
        u, v = q[0] / q[2] + 0.5, q[1] / q[2] + 0.5
        err = np.hypot(u - dec.x.ravel(), v - dec.y.ravel())
        m = (np.nan_to_num(err, nan=1e9) < threshold * 1.6).reshape(Hh, W).astype(np.uint8)
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        n, lab, stats, _ = cv2.connectedComponentsWithStats(m, 4)
        if n < 2:
            continue
        big = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        if stats[big, cv2.CC_STAT_AREA] < 200:
            continue
        region = (lab == big).astype(np.uint8)
        quad_cam = quad_from_mask(region)
        if quad_cam is None:
            continue
        qc = cv2.perspectiveTransform(to_cv(quad_cam)[None], H)[0] + 0.5
        quad_proj = order_quad(qc)
        border = sum(1 for x, y in quad_proj if x < 4 or y < 4 or x > proj_size[0] - 4 or y > proj_size[1] - 4)
        planes.append({"H": H, "cam_quad": quad_cam, "proj_quad": quad_proj, "background": border >= 2, "points": int(inl.sum())})
    return planes


def order_quad(pts):
    """TL, TR, BR, BL: clockwise from the left end of the top edge."""
    pts = np.asarray(pts, np.float64)
    c = pts.mean(0)
    ang = np.arctan2(pts[:, 1] - c[1], pts[:, 0] - c[0])
    s = pts[np.argsort(ang)]
    best, start = 1e18, 0
    for i in range(4):
        a, b = s[i], s[(i + 1) % 4]
        if b[0] <= a[0]:
            continue
        my = (a[1] + b[1]) / 2
        if my < best:
            best, start = my, i
    return np.roll(s, -start, 0)


def quad_from_mask(mask: np.ndarray):
    """Four corners of a (roughly quadrilateral) region: polygon approx + edge line fits."""
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return None
    cnt = max(cnts, key=cv2.contourArea)
    hull = cv2.convexHull(cnt)
    peri = cv2.arcLength(hull, True)
    approx = None
    for eps in np.linspace(0.005, 0.08, 30):
        a = cv2.approxPolyDP(hull, eps * peri, True)
        if len(a) == 4:
            approx = a[:, 0, :].astype(np.float64)
            break
    if approx is None:
        rect = cv2.minAreaRect(cnt)
        approx = cv2.boxPoints(rect)
    q = order_quad(approx + 0.5)
    # refine each edge with a line fit to contour points near it
    pts = cnt[:, 0, :].astype(np.float64) + 0.5
    lines = []
    for i in range(4):
        a, b = q[i], q[(i + 1) % 4]
        d = b - a
        L = np.linalg.norm(d)
        n = np.array([-d[1], d[0]]) / L
        t = ((pts - a) @ d) / (L * L)
        dist = np.abs((pts - a) @ n)
        sel = pts[(t > 0.1) & (t < 0.9) & (dist < 4)]
        if len(sel) >= 8:
            vx, vy, x0, y0 = cv2.fitLine(sel.astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
            nn = np.array([-vy, vx])
            lines.append((nn, -nn @ np.array([x0, y0])))
        else:
            lines.append((n, -n @ a))
    out = []
    for i in range(4):
        (n1, c1), (n2, c2) = lines[(i + 3) % 4], lines[i]
        A = np.array([n1, n2])
        out.append(np.linalg.solve(A, -np.array([c1, c2])) if abs(np.linalg.det(A)) > 1e-9 else q[i])
    return np.array(out)


def local_projector_point(dec: Decoded, cam_pt, radius: int = 12):
    """Projector coordinate of a camera point via a local homography (Moreno & Taubin)."""
    u, v = cam_pt
    x0, x1 = int(max(0, u - radius)), int(min(dec.valid.shape[1] - 1, u + radius))
    y0, y1 = int(max(0, v - radius)), int(min(dec.valid.shape[0] - 1, v + radius))
    yy, xx = np.mgrid[y0:y1 + 1, x0:x1 + 1]
    ok = dec.valid[y0:y1 + 1, x0:x1 + 1]
    if ok.sum() < 12:
        return None
    src = np.stack([xx[ok] + 0.5, yy[ok] + 0.5], 1)
    dst = np.stack([dec.x[y0:y1 + 1, x0:x1 + 1][ok], dec.y[y0:y1 + 1, x0:x1 + 1][ok]], 1)
    H, _ = cv2.findHomography(to_cv(src), to_cv(dst), 0)
    if H is None:
        return None
    p = cv2.perspectiveTransform(to_cv(np.array([[cam_pt]], np.float64)), H)[0, 0]
    return from_cv(p)


def calibrate_procam(object_points, cam_points, proj_points, cam_size, proj_size, fix_aspect=True):
    """Projector–camera calibration from several views of a planar target.

    object_points: list of (N,3) board corners per view (metres)
    cam_points:    list of (N,2) camera corners (FACADE coords)
    proj_points:   list of (N,2) projector coordinates of those corners (from local homographies)
    Returns dict with camera K/dist, projector K/dist, R, T (camera->projector), and RMS errors.
    """
    obj = [np.asarray(o, np.float32) for o in object_points]
    cp = [to_cv(c).astype(np.float32) for c in cam_points]
    pp = [to_cv(p).astype(np.float32) for p in proj_points]
    flags = cv2.CALIB_FIX_ASPECT_RATIO if fix_aspect else 0
    rms_c, Kc, dc, _, _ = cv2.calibrateCamera(obj, cp, cam_size, None, None, flags=flags | cv2.CALIB_ZERO_TANGENT_DIST)
    rms_p, Kp, dp, _, _ = cv2.calibrateCamera(obj, pp, proj_size, None, None, flags=flags | cv2.CALIB_ZERO_TANGENT_DIST)
    rms_s, Kc, dc, Kp, dp, R, T, _, _ = cv2.stereoCalibrate(obj, cp, pp, Kc, dc, Kp, dp, cam_size, flags=cv2.CALIB_USE_INTRINSIC_GUESS)
    return {"camera": {"K": Kc, "dist": dc, "rms": rms_c}, "projector": {"K": Kp, "dist": dp, "rms": rms_p}, "R": R, "T": T, "stereo_rms": rms_s}


def triangulate(dec: Decoded, calib: dict, stride: int = 2):
    """Camera–projector triangulation: structured light as a 3D scanner.

    Uses the projector column *and* row (over-determined): returns (N,3)
    points in the camera frame (metres) and the camera pixels they came from.
    """
    cam, proj = correspondences(dec, stride=stride)
    Kc, dc = calib["camera"]["K"], calib["camera"]["dist"]
    Kp, dp = calib["projector"]["K"], calib["projector"]["dist"]
    R, T = calib["R"], calib["T"]
    Pc = Kc @ np.hstack([np.eye(3), np.zeros((3, 1))])
    Pp = Kp @ np.hstack([R, T.reshape(3, 1)])
    uc = cv2.undistortPoints(to_cv(cam)[:, None, :], Kc, dc, P=Kc)[:, 0, :]
    up = cv2.undistortPoints(to_cv(proj)[:, None, :], Kp, dp, P=Kp)[:, 0, :]
    X = cv2.triangulatePoints(Pc, Pp, uc.T, up.T)
    X = (X[:3] / X[3]).T
    return X, cam


def write_ply(path, pts, colors=None):
    with open(path, "w", encoding="ascii") as f:
        f.write("ply\nformat ascii 1.0\n")
        f.write(f"element vertex {len(pts)}\nproperty float x\nproperty float y\nproperty float z\n")
        if colors is not None:
            f.write("property uchar red\nproperty uchar green\nproperty uchar blue\n")
        f.write("end_header\n")
        for i, p in enumerate(pts):
            if colors is not None:
                c = colors[i]
                f.write(f"{p[0]:.5f} {p[1]:.5f} {p[2]:.5f} {int(c[0])} {int(c[1])} {int(c[2])}\n")
            else:
                f.write(f"{p[0]:.5f} {p[1]:.5f} {p[2]:.5f}\n")


def solve_projector_pose(p3, p2, size, K_guess=None):
    """Projector intrinsics + pose from ≥ 6 3D↔2D points (cross-check for the browser solver)."""
    obj = np.asarray(p3, np.float32)[None]
    img = to_cv(p2).astype(np.float32)[None]
    W, H = size
    K0 = K_guess if K_guess is not None else np.array([[W, 0, W / 2], [0, W, H / 2], [0, 0, 1]], np.float64)
    flags = cv2.CALIB_USE_INTRINSIC_GUESS | cv2.CALIB_FIX_ASPECT_RATIO | cv2.CALIB_ZERO_TANGENT_DIST | cv2.CALIB_FIX_K1 | cv2.CALIB_FIX_K2 | cv2.CALIB_FIX_K3
    rms, K, dist, rvecs, tvecs = cv2.calibrateCamera(obj, img, (W, H), K0.copy(), None, flags=flags)
    R, _ = cv2.Rodrigues(rvecs[0])
    return {"K": K, "R": R, "t": tvecs[0].ravel(), "rms": rms}
