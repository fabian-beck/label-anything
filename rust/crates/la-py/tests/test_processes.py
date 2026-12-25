"""Processes forked from one that has placed labels (multiprocessing on Linux, web servers)."""

from __future__ import annotations

import multiprocessing
import os
from typing import Any, Dict

import pytest

import label_anything as la


def solve(n: int) -> Dict[str, Any]:
    points = [((i * 37) % 800, (i * 61) % 600) for i in range(n)]
    result = la.place(points, [f"p{i}" for i in range(n)], canvas=(800, 600))
    return {p.id: p.box for p in result.placements}


@pytest.mark.skipif(not hasattr(os, "fork"), reason="no fork on this platform")
@pytest.mark.filterwarnings("ignore:.*fork.*:DeprecationWarning")
def test_forked_processes_place_labels_too() -> None:
    expected = solve(200)  # starts the engine's threads: a forked process has none
    with multiprocessing.get_context("fork").Pool(2) as pool:
        for boxes in pool.map_async(solve, [200, 200]).get(timeout=60):
            assert boxes == expected
