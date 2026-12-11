"""Seaborn helpers: ``label_points(ax, data=df, x="col", y="col", label="col", **opts)``
for axes-level plots, and ``label_lines(ax)`` for the lines of a ``lineplot``.

Re-exported from the optional ``label-anything-extras`` package
(``pip install "label-anything[seaborn]"``).
"""

from __future__ import annotations

from ._extras import require

require("seaborn")

from label_anything_extras.seaborn import label_lines, label_points  # noqa: E402

__all__ = ["label_lines", "label_points"]
