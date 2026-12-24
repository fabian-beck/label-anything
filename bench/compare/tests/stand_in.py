"""A stand-in for another labeling tool in the tests of the comparison's cache: the built-in greedy solver, with
every solve counted in ``SOLVES`` (the problem's name)."""
from __future__ import annotations

from pathlib import Path

SOLVES: list[str | None] = []
MISSING: str | None = None
"""What ``available`` reports (None: installed)."""


def available() -> str | None:
    return MISSING


def version() -> str:
    return "1.0"


def solve(problem: dict, problem_path=None, options: dict | None = None) -> dict:
    from bench.solvers import greedy

    SOLVES.append(Path(problem_path).stem)
    return greedy.solve(problem)
