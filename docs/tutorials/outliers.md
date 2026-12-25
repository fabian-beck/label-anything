# Label your outliers in 5 lines

You have drawn a scatter plot and know which points matter. Labeling them takes five
lines: name the points, hand over the chart, read back the boxes.

The chart is an image, [`scatter.png`](gh:examples/tutorials/data/scatter.png) (800 × 600 px).
It shows 300 classes of a code base, size against coupling, with a trend line and axes.
[`outliers.csv`](gh:examples/tutorials/data/outliers.csv) lists the 20 outliers in canvas
pixels (origin top-left, y down):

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

    `read_file` loads the file into a string.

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

C, Go and the CLI read the problem as JSON,
[`outliers.json`](gh:examples/tutorials/data/outliers.json). It is the same problem the other
languages build:

```json
--8<-- "examples/tutorials/data/outliers.json:1:6"
    ...
  ]
}
```

The complete programs, with their imports and `main`, are
[`Outliers.java`](gh:examples/tutorials/java/Outliers.java),
[`outliers.c`](gh:examples/tutorials/c/outliers.c) and
[`main.go`](gh:examples/tutorials/go/outliers/main.go).

## What happened

![The 20 outliers labeled over the chart](../assets/figures/outliers.svg)

Most labels sit right next to their points, clear of the other points and labels. The point
of LayoutBuilder lies between those of IndexView and EventClient. So its label goes out on a
short leader, which makes clear whose label it is.

* **The background.** `scatter.png` became an obstacle. Every pixel that differs clearly
  from the white background is *ink*. Without a `canvas`, the canvas is the image size.
* **The preset.** `scatter` lets labels cover ink at a cost: they prefer empty space, but
  may touch a dot when nothing better is free
  ([avoidance](../reference/avoidance.md)).
* **The result.** Every label has its `box`, and one on a leader also its `leader`
  ([the result format](../reference/result.md)). A label that fits nowhere would be
  *omitted* ([how labels are placed](../reference/placement.md)).

All six programs get the same boxes.

## Variations

* **Too many outliers.** Pass every point and let the engine choose:
  `priority=la.Priority.outlierness()` with `max_labels=15`. The
  [matplotlib helper](../getting-started/python.md) does this.
* **Never touch the dots.** `avoid={"ink": "hard"}` makes the ink a hard obstacle. Give the
  size of the dots as well, `mark=la.Mark.circle(5)`: a label then sits beside its own dot, or
  on a leader where no place there is free ([labels over an image](raster-backgrounds.md)).
* **An SVG chart.** With the chart as SVG, dots, lines and text become separate obstacle
  classes, each with its own weight ([labels over an SVG chart](svg-background.md)).
* **Data coordinates.** `transform` maps data units to pixels, and `y_axis: "up"` flips
  the y axis ([the problem format](../reference/problem.md)). The plotting helpers do this
  for you.
