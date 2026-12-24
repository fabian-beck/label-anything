"""A stand-in for another labeling tool in the tests of the comparison's cache: the built-in greedy solver, with
every solve counted in ``SOLVES`` (how it was to meet the obstacles)."""
from __future__ import annotations

SOLVES: list[str | None] = []
MISSING: str | None = None
"""What ``available`` reports (None: installed)."""


def available() -> str | None:
    return MISSING


def version() -> str:
    return "1.0"


def solve(problem: dict, problem_path=None, options: dict | None = None) -> dict:
    from bench.solvers import greedy

    SOLVES.append((options or {}).get("soft"))
    return greedy.solve(problem)
