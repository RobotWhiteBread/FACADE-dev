"""Gray code + phase-shift structured light (numpy). Mirrors src/math/graycode.js.

Conventions: projector/camera pixel (i, j) has its centre at (i + 0.5, j + 0.5)
in FACADE coordinates. OpenCV uses integer centres; subtract 0.5 when handing
FACADE coordinates to OpenCV and add 0.5 on the way back (see `to_cv`).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math
import numpy as np


def gray_encode(n):
    n = np.asarray(n)
    return n ^ (n >> 1)


def gray_decode(g):
    g = np.asarray(g).astype(np.int64)
    n = g.copy()
    shift = g >> 1
    while np.any(shift):
        n ^= shift
        shift >>= 1
    return n


def bits_for(n: int) -> int:
    return max(1, math.ceil(math.log2(n)))


@dataclass
class Frame:
    kind: str                 # black | white | gray | phase
    axis: str | None = None   # x | y
    bit: int = 0
    inv: bool = False
    period: int = 16
    step: int = 0
    steps: int = 4


@dataclass
class Plan:
    width: int
    height: int
    frames: list[Frame]
    info: dict
    phase: dict | None = None
    axes: tuple = ("x", "y")


def make_plan(width: int, height: int, min_stripe: int = 2, phase: dict | None = None, axes=("x", "y")) -> Plan:
    frames = [Frame("black"), Frame("white")]
    info = {}
    for axis in axes:
        size = width if axis == "x" else height
        nbits = bits_for(size)
        if phase:
            k = round(math.log2(phase["period"]))
            bmin = max(0, k - 1)
        else:
            bmin = max(0, math.ceil(math.log2(min_stripe)) - 1)
        bmin = min(bmin, nbits - 1)
        info[axis] = {"nbits": nbits, "bmin": bmin, "size": size}
        for b in range(nbits - 1, bmin - 1, -1):
            frames.append(Frame("gray", axis, b, False))
            frames.append(Frame("gray", axis, b, True))
        if phase:
            for s in range(phase["steps"]):
                frames.append(Frame("phase", axis, period=phase["period"], step=s, steps=phase["steps"]))
    return Plan(width, height, frames, info, phase, tuple(axes))


def render_pattern(frame: Frame, width: int, height: int, gamma: float = 2.2) -> np.ndarray:
    """Projector drive image (float 0..1, gamma-encoded so the *light* is linear)."""
    if frame.kind == "black":
        return np.zeros((height, width), np.float32)
    if frame.kind == "white":
        return np.ones((height, width), np.float32)
    xs = np.arange(width)[None, :].repeat(height, 0)
    ys = np.arange(height)[:, None].repeat(width, 1)
    c = xs if frame.axis == "x" else ys
    if frame.kind == "gray":
        v = ((gray_encode(c) >> frame.bit) & 1) ^ int(frame.inv)
        return v.astype(np.float32)
    lin = 0.5 + 0.5 * np.cos(2 * np.pi * (c + 0.5) / frame.period - 2 * np.pi * frame.step / frame.steps)
    return (lin ** (1.0 / gamma)).astype(np.float32)


def pattern_light(frame: Frame, x, y):
    """Linear light emitted at projector pixel (x, y) (integer arrays)."""
    if frame.kind == "black":
        return np.zeros_like(x, dtype=np.float32)
    if frame.kind == "white":
        return np.ones_like(x, dtype=np.float32)
    c = x if frame.axis == "x" else y
    if frame.kind == "gray":
        return (((gray_encode(c) >> frame.bit) & 1) ^ int(frame.inv)).astype(np.float32)
    return (0.5 + 0.5 * np.cos(2 * np.pi * (c + 0.5) / frame.period - 2 * np.pi * frame.step / frame.steps)).astype(np.float32)


@dataclass
class Decoded:
    x: np.ndarray          # projector x per camera pixel (NaN = invalid)
    y: np.ndarray
    valid: np.ndarray
    contrast: np.ndarray
    plan: Plan = field(repr=False)

    @property
    def count(self) -> int:
        return int(self.valid.sum())


class Decoder:
    """Streaming decoder. Feed linear-luminance camera frames in plan order."""

    def __init__(self, plan: Plan, cam_w: int, cam_h: int, min_bit_ratio: float = 0.12):
        self.plan, self.w, self.h = plan, cam_w, cam_h
        shape = (cam_h, cam_w)
        self.black = np.zeros(shape, np.float32)
        self.white = np.zeros(shape, np.float32)
        self.code = {a: np.zeros(shape, np.int64) for a in plan.axes}
        self.weak = {a: np.zeros(shape, np.uint8) for a in plan.axes}
        self.S = {a: np.zeros(shape, np.float64) for a in plan.axes}
        self.C = {a: np.zeros(shape, np.float64) for a in plan.axes}
        self.pending = None
        self.k = min_bit_ratio

    def add(self, frame: Frame, lum: np.ndarray):
        lum = lum.astype(np.float32)
        if frame.kind == "black":
            self.black = lum
        elif frame.kind == "white":
            self.white = lum
        elif frame.kind == "gray":
            if not frame.inv:
                self.pending = lum
                return
            d = self.pending - lum
            self.code[frame.axis] |= (d > 0).astype(np.int64) << frame.bit
            self.weak[frame.axis] += (np.abs(d) < self.k * (self.white - self.black)).astype(np.uint8)
            self.pending = None
        elif frame.kind == "phase":
            a = 2 * np.pi * frame.step / frame.steps
            self.S[frame.axis] += lum * math.sin(a)
            self.C[frame.axis] += lum * math.cos(a)

    def finish(self, min_contrast: float = 0.03, min_modulation: float = 0.25) -> Decoded:
        con = self.white - self.black
        valid = con > min_contrast
        out = {}
        for axis in self.plan.axes:
            bmin, size = self.plan.info[axis]["bmin"], self.plan.info[axis]["size"]
            valid &= self.weak[axis] <= 1  # Gray code: at most one ambiguous bit
            binv = gray_decode(self.code[axis] >> bmin) << bmin
            if self.plan.phase:
                T, N = self.plan.phase["period"], self.plan.phase["steps"]
                S, C = self.S[axis], self.C[axis]
                amp = (2 / N) * np.hypot(S, C)
                valid &= amp >= min_modulation * con
                phi = np.mod(np.arctan2(S, C), 2 * np.pi)
                f = phi / (2 * np.pi) * T
                centre = binv + (1 << bmin) / 2
                m = np.round((centre - f) / T)
                v = m * T + f
            else:
                v = binv + (1 << bmin) / 2
            valid &= (v >= 0) & (v <= size)
            out[axis] = v
        x = np.where(valid, out["x"], np.nan).astype(np.float32)
        y = np.where(valid, out.get("y", np.zeros_like(con)), np.nan).astype(np.float32)
        return Decoded(x, y, valid, con, self.plan)


def srgb_to_linear(img_u8: np.ndarray) -> np.ndarray:
    c = img_u8.astype(np.float32) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_luma(img: np.ndarray) -> np.ndarray:
    """BGR/gray uint8 camera frame -> linear luminance."""
    if img.ndim == 2:
        return srgb_to_linear(img)
    lin = srgb_to_linear(img)
    return 0.0722 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.2126 * lin[..., 2]


def to_cv(pts):
    """FACADE pixel coordinates (centre = +0.5) -> OpenCV (centre = 0)."""
    return np.asarray(pts, np.float64) - 0.5


def from_cv(pts):
    return np.asarray(pts, np.float64) + 0.5
