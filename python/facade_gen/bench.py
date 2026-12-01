"""Benchmark a backend on synthetic projector-space conditioning.

    python -m facade_gen.bench --backend diffusers --frames 12 --out sample.jpg
"""
from __future__ import annotations

import argparse
import time

import cv2
import numpy as np

from .backends import make_backend


def synthetic(w=512, h=288):
    """Depth + normals of a sideboard-like box with a recessed bay, as the projector sees it."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    depth = np.zeros((h, w), np.float32)
    normal = np.zeros((h, w, 3), np.float32)
    body = (xx > 70) & (xx < 440) & (yy > 60) & (yy < 250)
    depth[body] = 0.7 - 0.0004 * (yy[body] - 60)
    normal[body] = (0, 0, 1)
    top = (xx > 60) & (xx < 450) & (yy > 40) & (yy <= 60)
    depth[top] = 0.75; normal[top] = (0, 1, 0)
    bay = (xx > 90) & (xx < 210) & (yy > 80) & (yy < 235)
    depth[bay] = 0.45; normal[bay] = (0, 0, 1)
    d8 = (np.clip(depth, 0, 1) * 255).astype(np.uint8)
    n8 = ((normal * 0.5 + 0.5) * 255 * (depth[..., None] > 0)).astype(np.uint8)[..., ::-1]  # BGR like cv2.imdecode
    return d8, np.ascontiguousarray(n8)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--backend", default="mock")
    ap.add_argument("--model", default=None)
    ap.add_argument("--steps", type=int, default=4)
    ap.add_argument("--frames", type=int, default=10)
    ap.add_argument("--prompt", default="weathered driftwood cabinet, salt crust, soft morning light, photorealistic")
    ap.add_argument("--out", default="sample.jpg")
    a = ap.parse_args(argv)
    t0 = time.perf_counter()
    be = make_backend(a.backend, model=a.model, steps=a.steps)
    print(f"backend {be.name} loaded in {time.perf_counter() - t0:.1f} s")
    depth, normal = synthetic()
    from .server import Bridge
    depth = Bridge.normalise_depth(depth)
    times, img = [], None
    for i in range(a.frames):
        t = time.perf_counter()
        img = be.generate({"prompt": a.prompt, "strength": 0.6, "seed": 42, "t": i * 0.1}, depth, normal)
        times.append(time.perf_counter() - t)
    steady = times[2:] or times
    print(f"{a.frames} frames · first {times[0]:.2f} s · steady {1 / np.mean(steady):.1f} fps ({np.mean(steady) * 1000:.0f} ms/frame) · {img.shape[1]}x{img.shape[0]}")
    cv2.imwrite(a.out, np.hstack([cv2.cvtColor(depth, cv2.COLOR_GRAY2BGR), normal, img]))
    print(f"wrote {a.out} (depth | normals | output)")


if __name__ == "__main__":
    main()
