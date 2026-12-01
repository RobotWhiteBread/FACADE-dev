import asyncio
import json

import cv2
import numpy as np
import pytest

pytest.importorskip("websockets")

from facade_gen.server import Bridge, pack_message, parse_message, serve  # noqa: E402
from facade_gen.backends import MockBackend  # noqa: E402


def frame(w=256, h=144):
    yy, xx = np.mgrid[0:h, 0:w]
    depth = np.where((xx > 40) & (xx < 210) & (yy > 20) & (yy < 120), 120 + (xx // 4), 0).astype(np.uint8)
    normal = np.zeros((h, w, 3), np.uint8); normal[..., 0] = 255; normal[..., 1] = 128; normal[..., 2] = 128
    return depth, normal


def test_roundtrip_message():
    depth, normal = frame()
    msg = pack_message({"prompt": "frost", "t": 1.0}, cv2.imencode(".png", depth)[1].tobytes(), cv2.imencode(".png", normal)[1].tobytes())
    hdr, d, n = parse_message(msg)
    assert hdr["prompt"] == "frost" and d.shape == depth.shape and n.shape == normal.shape


def test_mock_backend_masks_background():
    depth, normal = frame()
    jpg = Bridge(MockBackend()).render({"prompt": "moss", "t": 0}, depth, normal)
    img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
    assert img.shape[:2] == depth.shape
    assert img[5, 5].sum() < 10           # no object -> projector stays dark
    assert img[70, 120].sum() > 30        # object -> lit


def test_server_end_to_end():
    from websockets.asyncio.client import connect

    async def run():
        ready, stop = asyncio.Event(), asyncio.Event()
        task = asyncio.create_task(serve("127.0.0.1", 8799, Bridge(MockBackend()), ready, stop))
        await ready.wait()
        depth, normal = frame()
        async with connect("ws://127.0.0.1:8799") as ws:
            info = json.loads(await ws.recv())
            assert "mock" in info["info"]
            await ws.send(pack_message({"prompt": "ember", "t": 0.5}, cv2.imencode(".png", depth)[1].tobytes(), cv2.imencode(".png", normal)[1].tobytes()))
            reply = await asyncio.wait_for(ws.recv(), 10)
            img = cv2.imdecode(np.frombuffer(reply, np.uint8), cv2.IMREAD_COLOR)
            assert img.shape[:2] == depth.shape
        stop.set()
        await task

    asyncio.run(run())
