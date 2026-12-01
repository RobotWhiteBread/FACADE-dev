"""FACADE generative bridge.

The browser renders the object's depth and normals *from the projector's own
viewpoint* and streams them here. A backend turns them into a frame, which
goes straight back to the projector. Because the conditioning lives in
projector space, the generated image is aligned with the object by
construction — no extra mapping step, every shadow honours the real edges.

Wire format (one binary WebSocket message per frame, little-endian):
    u32 header_len | header JSON | u32 depth_len | depth PNG | u32 normal_len | normal PNG
Reply: one binary message, a JPEG at the requested size. Text messages carry
{"info": "..."} status lines.

Run:  python -m facade_gen.server --backend mock
      python -m facade_gen.server --backend diffusers --model <sd15 model id>
"""
from __future__ import annotations

import argparse
import asyncio
import json
import struct
import time

import cv2
import numpy as np

from .backends import make_backend


def parse_message(buf: bytes):
    off = 0

    def take():
        nonlocal off
        (n,) = struct.unpack_from("<I", buf, off)
        off += 4
        chunk = buf[off:off + n]
        off += n
        return chunk

    header = json.loads(take().decode("utf-8"))
    depth = cv2.imdecode(np.frombuffer(take(), np.uint8), cv2.IMREAD_GRAYSCALE)
    normal = cv2.imdecode(np.frombuffer(take(), np.uint8), cv2.IMREAD_COLOR)  # BGR
    return header, depth, normal


def pack_message(header: dict, depth_png: bytes, normal_png: bytes) -> bytes:
    h = json.dumps(header).encode("utf-8")
    return struct.pack("<I", len(h)) + h + struct.pack("<I", len(depth_png)) + depth_png + struct.pack("<I", len(normal_png)) + normal_png


class Bridge:
    def __init__(self, backend, quality: int = 85, temporal: float = 0.35):
        self.backend, self.quality, self.temporal = backend, quality, temporal
        self.prev = None
        self.frames = 0
        self.t_last = time.perf_counter()

    @staticmethod
    def normalise_depth(depth: np.ndarray) -> np.ndarray:
        """Stretch the object's own depth range to the full scale (near = bright).

        The browser encodes distance from the projector over a fixed 0.5–5 m
        window, so a 40 cm deep sideboard occupies a narrow grey band. Depth
        ControlNets are trained on full-range, per-image normalised maps.
        """
        m = depth > 0
        if m.sum() < 16:
            return depth
        lo, hi = np.percentile(depth[m], [1, 99])
        out = np.zeros_like(depth)
        out[m] = np.clip((depth[m].astype(np.float32) - lo) / max(hi - lo, 1.0) * 215 + 40, 0, 255).astype(np.uint8)
        return out

    def render(self, header, depth, normal) -> bytes:
        depth = self.normalise_depth(depth)
        img = self.backend.generate(header, depth, normal)  # BGR uint8
        # temporal smoothing: diffusion output flickers; projected flicker is fatiguing
        if self.prev is not None and self.prev.shape == img.shape and self.temporal > 0:
            img = cv2.addWeighted(img, 1 - self.temporal, self.prev, self.temporal, 0)
        # keep the projector dark wherever there is no object
        mask = (depth > 0).astype(np.uint8)
        mask = cv2.GaussianBlur(mask.astype(np.float32), (5, 5), 0)[..., None]
        img = (img.astype(np.float32) * mask).astype(np.uint8)
        self.prev = img
        ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, self.quality])
        self.frames += 1
        return jpg.tobytes()

    async def handler(self, ws):
        await ws.send(json.dumps({"info": f"backend {self.backend.name} ready"}))
        async for msg in ws:
            if isinstance(msg, str):
                continue
            header, depth, normal = parse_message(msg)
            jpg = await asyncio.to_thread(self.render, header, depth, normal)
            await ws.send(jpg)
            now = time.perf_counter()
            if now - self.t_last > 5:
                await ws.send(json.dumps({"info": f"{self.frames / (now - self.t_last):.1f} fps ({self.backend.name})"}))
                self.frames, self.t_last = 0, now


async def serve(host: str, port: int, bridge: Bridge, ready: asyncio.Event | None = None, stop: asyncio.Event | None = None):
    from websockets.asyncio.server import serve as ws_serve

    async with ws_serve(bridge.handler, host, port, max_size=32 * 1024 * 1024) as server:
        if ready:
            ready.set()
        print(f"FACADE generative bridge on ws://{host}:{port}  (backend: {bridge.backend.name})")
        if stop:
            await stop.wait()
        else:
            await server.serve_forever()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--backend", default="mock", choices=["mock", "diffusers", "streamdiffusion"])
    ap.add_argument("--model", default=None, help="base model id/path for diffusion backends")
    ap.add_argument("--steps", type=int, default=4)
    ap.add_argument("--temporal", type=float, default=0.35, help="blend with the previous frame (0..1)")
    args = ap.parse_args(argv)
    backend = make_backend(args.backend, model=args.model, steps=args.steps)
    asyncio.run(serve(args.host, args.port, Bridge(backend, temporal=args.temporal)))


if __name__ == "__main__":
    main()
