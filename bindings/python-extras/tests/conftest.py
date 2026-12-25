"""Headless plotting for the helper tests."""

from __future__ import annotations

import os
from typing import Iterator

os.environ.setdefault("MPLBACKEND", "Agg")

import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _matplotlib() -> Iterator[None]:
    """The defaults of matplotlib, whatever the machine's ``matplotlibrc`` says, and no figure left."""
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        yield None
        return
    plt.rcdefaults()
    yield None
    plt.close("all")
