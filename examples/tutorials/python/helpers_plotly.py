"""The Plotly helper (docs/reference/python.md): annotations and leader shapes for a
Plotly scatter plot. Writes plotly.html."""

import csv

# --8<-- [start:plotly]
import plotly.graph_objects as go
import label_anything as la
from label_anything_extras.plotly import label_points

rows = list(csv.DictReader(open("points.csv")))
x = [float(r["x"]) for r in rows]
y = [600 - float(r["y"]) for r in rows]
fig = go.Figure(go.Scatter(x=x, y=y, mode="markers", marker={"size": 6}))
out = label_points(fig, x, y, [r["name"] for r in rows],
                   priority=la.Priority.outlierness(), max_labels=15)
fig.write_html("plotly.html", include_plotlyjs="cdn")
# --8<-- [end:plotly]
assert out.result.stats["hard_violations"] == 0 and len(out.annotations) == len(out.result.placed) > 0
print("ok")
