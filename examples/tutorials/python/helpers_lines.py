"""The matplotlib helper for lines (docs/getting-started/python.md): label the lines of a
chart along them instead of a legend. Writes matplotlib-lines.png."""

import math

import matplotlib

matplotlib.use("Agg")

# --8<-- [start:lines]
import matplotlib.pyplot as plt
from label_anything_extras.matplotlib import label_lines

t = [i / 10 for i in range(101)]
fig, ax = plt.subplots(figsize=(7, 4), dpi=100)
ax.plot(t, [math.sin(v) + 0.3 * v for v in t], label="measured signal")
ax.plot(t, [4 - 0.35 * v for v in t], label="linear trend")
ax.plot(t, [0.05 * v * v for v in t], label="quadratic growth")
ax.set_title("Three series, labeled along their lines")
out = label_lines(ax, fontsize=9)                         # the lines with a label, as a legend lists them
fig.savefig("matplotlib-lines.png", dpi=150)
print([(p.id, p.anchor_side, round(p.rotation)) for p in out.result.placements])
# --8<-- [end:lines]
assert out.result.stats["hard_violations"] == 0 and len(out.result.placed) == 3, out.result
assert all(p.model == "internal" and p.rotation for p in out.result.placements)
assert [x.get_text() for x in out.texts] == ["measured signal", "linear trend", "quadratic growth"]
print("ok")
