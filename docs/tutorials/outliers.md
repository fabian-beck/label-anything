# Label your outliers in 5 lines

You have drawn a scatter plot and know which points matter. Labeling them takes five
lines: name the points, hand over the chart, read back the boxes.

The chart is an image, `scatter.png` (800 × 600 px). It shows 300 classes of a code base,
size against coupling, with a trend line and axes. `outliers.csv` lists the 20 outliers in
canvas pixels (origin top-left, y down):

```text
--8<-- "examples/tutorials/data/outliers.csv:1:4"
...
```

## The five lines

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/outliers.py:five"
    ```

=== "JavaScript"

    ```js
    --8<-- "examples/tutorials/js/outliers.mjs:five"
    ```

    In a browser, pass the chart's pixels instead of a file:
    `place(problem, { raster: ctx.getImageData(0, 0, 800, 600) })`.

=== "Java"

    ```java
    --8<-- "examples/tutorials/java/Outliers.java:five"
    ```

=== "C"

    ```c
    --8<-- "examples/tutorials/c/outliers.c:five"
    ```

    `read_file` loads the file into a string; the complete program is
    [`examples/tutorials/c/outliers.c`](gh:examples/tutorials/c/outliers.c).

=== "Go"

    ```go
    --8<-- "examples/tutorials/go/outliers/main.go:five"
    ```

=== "CLI"

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:five"
    ```

    Or straight from the CSV file:

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:csv"
    ```

C, Go and the CLI read the problem as JSON. It is the same problem the other languages build:

```json
--8<-- "examples/tutorials/data/outliers.json:1:6"
    ...
  ]
}
```

## What happened

![The 20 outliers labeled over the chart](../assets/figures/outliers.svg)

Each label sits right next to its point. It keeps a little space from other points and
more from other labels, so that two labels never read as one. The exception is
LayoutBuilder: its point lies between those of IndexView and EventClient, and a label
beside it would be as near their points as its own. So it goes out on a short leader,
which makes clear whose label it is.

* **The background.** `scatter.png` became a raster obstacle in `ink` mode. Every pixel
  that differs clearly from the white background is *ink*. The light grid lines are close
  enough to white not to count. Without a `canvas`, the canvas is the image size.
* **The preset.** `scatter` makes covering ink cheap but not free: labels prefer empty
  space, but may touch a dot when nothing better is free
  ([avoidance](../how-it-works/avoidance.md)).
* **The candidates.** The engine tries each label at positions around its mark and, on a
  leader, farther away. If none is free, it falls back step by step: a shorter text,
  wrapping, displacing a less important label, shrinking. Only then is the
  label omitted ([how labels are placed](../how-it-works/placement.md)).
* **The result.** Every label has its `box`, and LayoutBuilder's also a `leader`
  ([the result format](../reference/result.md)). `stats` reports `placed: 20`,
  `hard_violations: 0` and `leader_crossings: 0`; an independent check counts the last two.

All six programs get the same boxes.

## Variations

* **Too many outliers.** Pass every point and let the engine choose:
  `priority=la.Priority.outlierness()` with `max_labels=15`. The
  [matplotlib helper](../getting-started/python.md) does this.
* **Never touch the dots.** `avoid={"ink": "hard"}` makes the ink a hard obstacle. Labels
  without a free place beside their dot get leaders
  ([labels over an image](raster-backgrounds.md)).
* **An SVG chart.** With the chart as SVG, dots, lines and text become separate obstacle
  classes, each with its own weight ([labels over an SVG chart](svg-background.md)).
* **Data coordinates.** `transform` maps data units to pixels, and `y_axis: "up"` flips
  the y axis ([the problem format](../reference/problem.md)). The plotting helpers do this
  for you.
