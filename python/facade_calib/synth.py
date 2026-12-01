"""A tiny numpy ray caster for testing calibration without hardware.

Scene = a list of rectangles (origin, u, v, albedo). A virtual projector lights
them, a virtual camera looks at them. Occlusion from the projector is honoured.
"""
from __future__ import annotations

import numpy as np

from .graycode import pattern_light


def look_at(eye, target, up=(0, 1, 0)):
    eye, target, up = map(lambda a: np.asarray(a, np.float64), (eye, target, up))
    z = target - eye
    z /= np.linalg.norm(z)
    x = np.cross(z, up)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    R = np.stack([x, y, z])
    t = -R @ eye
    return R, t


class PinholeCam:
    def __init__(self, K, R, t, w, h):
        self.K, self.R, self.t, self.w, self.h = np.asarray(K, float), np.asarray(R, float), np.asarray(t, float), w, h

    @property
    def centre(self):
        return -self.R.T @ self.t

    def project(self, X):
        Xc = X @ self.R.T + self.t
        uv = Xc @ self.K.T
        return uv[..., :2] / uv[..., 2:3], Xc[..., 2]

    def rays(self):
        ys, xs = np.mgrid[0:self.h, 0:self.w]
        pix = np.stack([xs + 0.5, ys + 0.5, np.ones_like(xs, dtype=float)], -1)
        d = pix @ np.linalg.inv(self.K).T
        d = d @ self.R  # to world: R^T d
        d /= np.linalg.norm(d, axis=-1, keepdims=True)
        return self.centre, d


def intersect(origin, dirs, rects):
    """Nearest hit of rays against rectangles. Returns (t, rect index) arrays."""
    shape = dirs.shape[:-1]
    best_t = np.full(shape, np.inf)
    best_i = np.full(shape, -1)
    for i, r in enumerate(rects):
        o, u, v = (np.asarray(r[k], float) for k in ("origin", "u", "v"))
        n = np.cross(u, v)
        denom = dirs @ n
        with np.errstate(divide="ignore", invalid="ignore"):
            t = ((o - origin) @ n) / denom
        P = origin + dirs * t[..., None]
        rel = P - o
        a = rel @ u / (u @ u)
        b = rel @ v / (v @ v)
        hit = (t > 1e-6) & (a >= 0) & (a <= 1) & (b >= 0) & (b <= 1) & (t < best_t)
        best_t = np.where(hit, t, best_t)
        best_i = np.where(hit, i, best_i)
    return best_t, best_i


class Scene:
    def __init__(self, rects, projector: PinholeCam, camera: PinholeCam, ambient=0.02, gain=0.8, noise=0.004, seed=0):
        self.rects, self.proj, self.cam = rects, projector, camera
        self.ambient, self.gain, self.noise = ambient, gain, noise
        self.rng = np.random.default_rng(seed)
        o, d = camera.rays()
        t, idx = intersect(o, d, rects)
        self.hit = idx >= 0
        X = o + d * np.where(self.hit, t, 0)[..., None]
        uv, z = projector.project(X)
        # projector-side occlusion: is X the first thing the projector hits?
        pc = projector.centre
        dirp = X - pc
        dist = np.linalg.norm(dirp, axis=-1)
        tp, _ = intersect(pc, dirp / np.maximum(dist[..., None], 1e-9), rects)
        lit = self.hit & (z > 0) & (np.abs(tp - dist) < 1e-3)
        px = np.floor(uv[..., 0]).astype(int)
        py = np.floor(uv[..., 1]).astype(int)
        inside = lit & (px >= 0) & (py >= 0) & (px < projector.w) & (py < projector.h)
        self.px, self.py, self.inside = np.clip(px, 0, projector.w - 1), np.clip(py, 0, projector.h - 1), inside
        self.true_proj = uv  # continuous projector coords (FACADE convention: centre = +0.5 is built into K usage)
        alb = np.zeros(self.hit.shape)
        for i, r in enumerate(rects):
            alb[idx == i] = r.get("albedo", 0.8)
        self.albedo = alb
        self.X = X
        self.idx = idx

    def capture(self, frame):
        L = pattern_light(frame, self.px, self.py) * self.inside
        img = self.ambient * self.albedo + self.gain * self.albedo * L
        img = img + self.rng.normal(0, self.noise, img.shape)
        return np.clip(img, 0, 1).astype(np.float32)


def box_rects(w=0.6, h=0.4, d=0.4, albedo=0.85):
    """Front, right and top faces of a box resting on y = 0, plus a back wall."""
    x0, z0 = -w / 2, d / 2
    return [
        {"origin": [x0, h, z0], "u": [w, 0, 0], "v": [0, -h, 0], "albedo": albedo, "name": "front"},
        {"origin": [x0 + w, h, z0], "u": [0, 0, -d], "v": [0, -h, 0], "albedo": albedo * 0.9, "name": "right"},
        {"origin": [x0, h, -z0], "u": [w, 0, 0], "v": [0, 0, d], "albedo": albedo * 0.95, "name": "top"},
        {"origin": [-2, 2, -0.8], "u": [4, 0, 0], "v": [0, -2, 0], "albedo": 0.6, "name": "wall"},
    ]
