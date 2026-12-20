---
title: Label placement for charts, maps and diagrams
description: Label Anything places labels and leaders in scatterplots, maps, node-link diagrams and illustrations, avoiding what must stay visible, from any language.
template: home.html
hide:
  - navigation
  - toc
---

## What it does

<div class="grid cards la-steps" markdown>

-   :material-numeric-1-circle:{ .lg .middle } **You describe**

    ---

    The items to label — points, shapes, lines, areas — with their labels, and what must
    stay visible.

-   :material-numeric-2-circle:{ .lg .middle } **It places**

    ---

    Each label goes beside its item or on a leader line, without overlaps. What does not
    fit is left out, least important first, with the reason.

-   :material-numeric-3-circle:{ .lg .middle } **You draw**

    ---

    Boxes and leaders come back as plain coordinates, to draw with matplotlib, D3, Canvas,
    SVG or anything else.

</div>

## Examples

<div class="la-slides" markdown>

<figure markdown data-la-example="economies" data-la-slide="Chart">
[![The world's economies as a labeled bubble chart](assets/figures/economies.svg)](assets/figures/economies.svg)
<figcaption>The world's economies: each country a bubble sized by its GDP (Natural Earth,
2019).</figcaption>
</figure>

<figure markdown data-la-example="europe" data-la-slide="Map">
[![The countries, capitals and main rivers of Europe, labeled](assets/figures/europe.svg)](assets/figures/europe.svg)
<figcaption>The countries, capitals and main rivers of Europe (Natural Earth).</figcaption>
</figure>

<figure markdown data-la-example="retina" data-la-slide="Photograph">
[![A fundus photograph with its parts labeled in the margins](assets/figures/retina.svg)](assets/figures/retina.svg)
<figcaption>The back of an eye, its parts named in the margins (fundus photograph by
M. Häggström, CC0).</figcaption>
</figure>

<figure markdown data-la-example="modules" data-la-slide="Diagram">
[![The module graph of the library's TypeScript packages, labeled](assets/figures/modules.svg)](assets/figures/modules.svg)
<figcaption>The imports between this library's TypeScript modules; the most imported in
bold.</figcaption>
</figure>

</div>

The scripts that make these figures are in
[`examples/showcase/`](gh:examples/showcase/make_showcase.py).

## Why Label Anything

<div class="grid cards la-why" markdown>

-   :material-shield-check-outline:{ .lg .middle } **What matters stays visible**

    ---

    Say what labels must never cover and what they may cover at a cost. The background can
    be shapes, an SVG or an image. [Avoidance](reference/avoidance.md)

-   :material-sort-variant:{ .lg .middle } **You decide what goes**

    ---

    When not everything fits, your priorities decide which labels stay. The result explains
    every omission. [Priority](tutorials/priority.md)

-   :material-code-braces:{ .lg .middle } **Every language, one result**

    ---

    One problem format for Python, JavaScript, Java, Rust, C, Go and the command line, with
    the same placements in every language. [Get started](getting-started/index.md)

-   :material-scale-balance:{ .lg .middle } **Measured against other tools**

    ---

    Tested with widely used labeling tools on the same charts, maps and networks.
    <!-- la:bench teaser --> [Comparison](comparison.md)

</div>

## Five lines

The outliers of a scatter plot, labeled from six languages. The chart is an image, and a
CSV file lists the points to label ([the tutorial](tutorials/outliers.md)).

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/outliers.py:five"
    ```

=== "JavaScript"

    ```js
    --8<-- "examples/tutorials/js/outliers.mjs:five"
    ```

=== "Java"

    ```java
    --8<-- "examples/tutorials/java/Outliers.java:five"
    ```

=== "C"

    ```c
    --8<-- "examples/tutorials/c/outliers.c:five"
    ```

=== "Go"

    ```go
    --8<-- "examples/tutorials/go/outliers/main.go:five"
    ```

=== "CLI"

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:five"
    ```

## Where next

* [Gallery](gallery.md): more maps, charts, photographs, networks and animations.
* [Get started](getting-started/index.md) in Python, JavaScript, Java, Rust, C, Go or on
  the command line.
* [Tutorials](tutorials/index.md): one task each, with code and a picture of the result.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.

Label Anything places labels in graphics. It is not a tool for labeling data, and it is
unrelated to the segmentation model of the same name
([ECAI 2025](https://doi.org/10.3233/FAIA251289)).
