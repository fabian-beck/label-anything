# Label the outliers of a chart

The chart is an image, [`scatter.png`](gh:examples/tutorials/data/scatter.png) (800 × 600 px).
It shows 300 classes of a code base, size against coupling, with a trend line and axes.
[`outliers.csv`](gh:examples/tutorials/data/outliers.csv) lists the 20 outliers in canvas
pixels (origin top left, y down):

```text
--8<-- "examples/tutorials/data/outliers.csv:1:4"
...
```

## The program

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/outliers.py:place"
    ```

=== "JavaScript"

    ```js
    --8<-- "examples/tutorials/js/outliers.mjs:place"
    ```

    In a browser, pass the chart's pixels instead of a file:
    `place(problem, { raster: ctx.getImageData(0, 0, 800, 600) })`.

=== "Java"

    ```java
    --8<-- "examples/tutorials/java/Outliers.java:place"
    ```

=== "C"

    ```c
    --8<-- "examples/tutorials/c/outliers.c:place"
    ```

    `read_file` loads the file into a string.

=== "Go"

    ```go
    --8<-- "examples/tutorials/go/outliers/main.go:place"
    ```

=== "CLI"

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:place"
    ```

    Or from the problem as JSON:

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:json"
    ```

The complete programs are on GitHub, such as
[`Outliers.java`](gh:examples/tutorials/java/Outliers.java),
[`outliers.c`](gh:examples/tutorials/c/outliers.c) and
[`main.go`](gh:examples/tutorials/go/outliers/main.go). Those in C and Go read the problem as
JSON from [`outliers.json`](gh:examples/tutorials/data/outliers.json). The others build the same
problem from the CSV file:

```json
--8<-- "examples/tutorials/data/outliers.json:1:8"
    ...
  ]
}
```

## The result

![The 20 outliers labeled over the chart](../assets/figures/outliers.svg)

All six programs get the same boxes. Most labels sit right next to their points. The point of
LayoutBuilder lies between two others, so its label stands on a short leader. The label of
EventClient covers a bit of the trend line, which costs less than a leader.

* **Background.** Every pixel of `scatter.png` that differs clearly from its white
  background is *ink*, an obstacle. The canvas is as large as the image.
* **Preset.** `scatter` lets labels cover ink at a cost. They prefer empty space, but may
  touch a dot when nothing better is free ([avoidance](../reference/avoidance.md)).
* **Result.** Every label has a `box`, and one on a leader also a `leader`
  ([the result format](../reference/result.md)). A label that fits nowhere would be
  *omitted* ([how labels are placed](../reference/placement.md)).

## Variations

* **Let the engine choose the outliers.** Pass every point, with
  `priority=la.Priority.outlierness()` and `max_labels=15`. The
  [matplotlib helper](../getting-started/python.md#matplotlib) does this.
* **Never touch the dots.** `avoid={"ink": "hard"}` makes the ink a hard obstacle. Give the
  size of the dots as well, such as `mark=la.Mark.circle(5)`: a label then stands beside its
  dot, or on a leader if no place there is free ([labels over an image](raster-backgrounds.md)).
* **An SVG chart.** Dots, lines and text of an SVG become separate obstacle classes, each
  with its own weight ([labels over an SVG chart](svg-background.md)).
* **Data coordinates.** `transform` maps data units to pixels, and `y_axis: "up"` flips
  the y axis ([the problem format](../reference/problem.md)). The plotting helpers do this
  for you.
