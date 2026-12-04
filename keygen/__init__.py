"""keygen — 3D-printable multi-colour name keychains from text."""

__version__ = "0.1.0"

from .model import Config, build  # noqa: F401
from .pipeline import render  # noqa: F401

__all__ = ["Config", "build", "render", "__version__"]
