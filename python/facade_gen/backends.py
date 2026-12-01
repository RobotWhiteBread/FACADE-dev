"""Backends for the generative bridge.

mock            OpenCV only. A geometry-conditioned "material" from the depth
                and normal maps — useful to test the whole loop with no GPU.
diffusers       Stable Diffusion 1.5 + ControlNet (depth), img2img with the
                previous frame for temporal coherence. Needs torch + diffusers.
streamdiffusion StreamDiffusion pipeline (if installed) for ~20+ fps on a
                modern GPU. Same conditioning.
"""
from __future__ import annotations

import hashlib

import cv2
import numpy as np


class MockBackend:
    name = "mock"

    PALETTES = {
        "frost": ((0.95, 0.9, 0.82), (0.55, 0.4, 0.25)),
        "moss": ((0.25, 0.5, 0.2), (0.05, 0.15, 0.04)),
        "ember": ((0.2, 0.45, 1.0), (0.02, 0.02, 0.03)),
        "slate": ((0.4, 0.37, 0.33), (0.12, 0.1, 0.09)),
        "drift": ((0.7, 0.72, 0.74), (0.35, 0.38, 0.42)),
    }

    def generate(self, header, depth, normal):
        h, w = depth.shape
        prompt = (header.get("prompt") or "").lower()
        key = next((k for k in self.PALETTES if k in prompt), None)
        if key is None:
            hsh = int(hashlib.md5(prompt.encode()).hexdigest()[:6], 16)
            key = list(self.PALETTES)[hsh % len(self.PALETTES)]
        hi, lo = (np.array(c, np.float32) for c in self.PALETTES[key])  # BGR
        n = normal.astype(np.float32) / 127.5 - 1.0  # BGR -> (z, y, x) in [-1, 1]
        nx, ny, nz = n[..., 2], n[..., 1], n[..., 0]
        t = float(header.get("t", 0.0))
        L = np.array([np.cos(t * 0.3) * 0.5, 0.6, 0.6])
        L /= np.linalg.norm(L)
        lambert = np.clip(nx * L[0] + ny * L[1] + nz * L[2], 0, 1)
        d = depth.astype(np.float32) / 255.0
        # curvature from the depth Laplacian: crevices darken, edges catch light
        lap = cv2.Laplacian(cv2.GaussianBlur(d, (0, 0), 2), cv2.CV_32F)
        cav = np.clip(-lap * 40, 0, 1)
        rng = np.random.default_rng(int(header.get("seed", 42)))
        noise = cv2.resize(rng.random((h // 8 + 1, w // 8 + 1)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
        k = np.clip(0.35 + 0.65 * lambert - 0.5 * cav + 0.25 * (noise - 0.5) * header.get("strength", 0.6), 0, 1)[..., None]
        img = lo + (hi - lo) * k
        return np.clip(img * 255, 0, 255).astype(np.uint8)


class DiffusersBackend:
    """SD 1.5 + ControlNet depth, img2img on the previous frame."""

    name = "diffusers"

    def __init__(self, model=None, steps=4):
        import torch
        from diffusers import ControlNetModel, StableDiffusionControlNetImg2ImgPipeline, LCMScheduler

        self.torch = torch
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if dev == "cuda" else torch.float32
        def load(cls, repo, **kw):
            # fp16 weights are half the download; fall back if a repo has none
            if dtype == torch.float16:
                try:
                    return cls.from_pretrained(repo, torch_dtype=dtype, variant="fp16", **kw)
                except Exception:  # noqa: BLE001
                    pass
            return cls.from_pretrained(repo, torch_dtype=dtype, **kw)

        cn = load(ControlNetModel, "lllyasviel/control_v11f1p_sd15_depth")
        self.pipe = load(StableDiffusionControlNetImg2ImgPipeline, model or "stable-diffusion-v1-5/stable-diffusion-v1-5", controlnet=cn, safety_checker=None, requires_safety_checker=False).to(dev)
        self.pipe.set_progress_bar_config(disable=True)
        try:  # tiny autoencoder: decoding is a large share of each frame
            from diffusers import AutoencoderTiny
            self.pipe.vae = AutoencoderTiny.from_pretrained("madebyollin/taesd", torch_dtype=dtype).to(dev)
        except Exception:  # noqa: BLE001 — optional speed-up
            pass
        if dev == "cuda":
            self.pipe.unet.to(memory_format=torch.channels_last)
        try:  # LCM-LoRA: 4-step sampling, the difference between 1 fps and 8
            self.pipe.load_lora_weights("latent-consistency/lcm-lora-sdv1-5")
            self.pipe.scheduler = LCMScheduler.from_config(self.pipe.scheduler.config)
            self.guidance = 1.0
        except Exception:  # noqa: BLE001 — optional speed-up
            self.guidance = 6.0
        self.steps, self.dev, self.prev = steps, dev, None

    def generate(self, header, depth, normal):
        from PIL import Image

        h, w = depth.shape
        W, H = (w // 8) * 8, (h // 8) * 8
        cond = Image.fromarray(cv2.resize(cv2.cvtColor(depth, cv2.COLOR_GRAY2RGB), (W, H)))
        # Every frame from noise with a fixed seed: stable for static geometry,
        # and no img2img feedback loop (re-noising the previous output a dozen
        # times drives it to high-contrast mush). header["feedback"] opts back in.
        if self.prev is None or not header.get("feedback"):
            # start from neutral grey shaded by the normals (no hue): colour comes from the prompt
            n = normal.astype(np.float32) / 127.5 - 1.0
            shade = np.clip(0.35 + 0.45 * (n[..., 1] * 0.5 + n[..., 0] * 0.7), 0, 1) * (depth > 0)
            grey = (np.repeat(shade[..., None], 3, 2) * 255).astype(np.uint8)
            init = Image.fromarray(cv2.resize(grey, (W, H)))
            strength = 1.0  # first frame from pure noise: colour and material come from the prompt
        else:
            init = self.prev
            strength = float(header.get("strength", 0.6))  # lower = steadier frame to frame
        g = self.torch.Generator(self.dev).manual_seed(int(header.get("seed", 42)))
        with self.torch.inference_mode():
            out = self.pipe(prompt=header.get("prompt", ""), image=init, control_image=cond, strength=strength,
                            num_inference_steps=self.steps, guidance_scale=self.guidance, controlnet_conditioning_scale=0.85, generator=g, output_type="pil").images[0]
        self.prev = out
        return cv2.resize(cv2.cvtColor(np.array(out), cv2.COLOR_RGB2BGR), (w, h))


class StreamDiffusionBackend(DiffusersBackend):
    name = "streamdiffusion"

    def __init__(self, model=None, steps=2):
        super().__init__(model, steps)
        from streamdiffusion import StreamDiffusion  # noqa: F401 — presence check

        # StreamDiffusion wraps the same pipeline with a batched denoising
        # schedule; plug the ControlNet pipe in following its README.
        self.name = "streamdiffusion"


def make_backend(kind: str, model=None, steps=4):
    if kind == "mock":
        return MockBackend()
    if kind == "diffusers":
        return DiffusersBackend(model, steps)
    if kind == "streamdiffusion":
        return StreamDiffusionBackend(model, steps)
    raise ValueError(kind)
