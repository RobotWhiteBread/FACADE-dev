"""FACADE camera-assisted calibration (OpenCV). See `python -m facade_calib --help`."""
from .graycode import make_plan, Decoder, render_pattern, gray_encode, gray_decode  # noqa: F401

__version__ = "0.1.0"
