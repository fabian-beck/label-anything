"""The matplotlib helper on panels that share their axes (docs/reference/python.md): plot into
all of them, then label. Writes panels.png."""

# --8<-- [start:panels]
import matplotlib.pyplot as plt
from label_anything_extras.matplotlib import label_points

names = ["anchor", "beacon", "compass"]
panels = {"before": ([1, 2, 3], [2, 5, 4]), "after": ([2, 5, 8], [3, 9, 7])}
fig, axes = plt.subplots(1, 2, sharex=True, sharey=True, figsize=(8, 3.5))
for ax, (title, (x, y)) in zip(axes, panels.items()):
    ax.scatter(x, y)
    ax.set_title(title)
for ax, (x, y) in zip(axes, panels.values()):
    out = label_points(ax, x, y, names)
fig.savefig("panels.png")
# --8<-- [end:panels]
assert len(out.result.placed) == 3 and axes[0].get_xlim()[1] > 8, out.result
print("ok")
