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

    The points, shapes, lines and areas to label, their labels, and what must stay
    visible.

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
<figcaption>The world's economies: GDP per person across, population up, each bubble
sized by GDP (Natural Earth, mostly 2019).</figcaption>
</figure>

<figure markdown data-la-example="europe" data-la-slide="Map">
[![The countries, capitals and main rivers of Europe, labeled](assets/figures/europe.svg)](assets/figures/europe.svg)
<figcaption>The countries, capitals and main rivers of Europe (borders and
rivers: Natural Earth).</figcaption>
</figure>

<figure markdown data-la-example="retina" data-la-slide="Photograph">
[![A fundus photograph with its parts labeled in the margins](assets/figures/retina.svg)](assets/figures/retina.svg)
<figcaption>The back of an eye, its parts named on both sides (photograph by M. Häggström,
CC0).</figcaption>
</figure>

<figure markdown data-la-example="modules" data-la-slide="Diagram">
[![The module graph of the library's TypeScript packages, labeled](assets/figures/modules.svg)](assets/figures/modules.svg)
<figcaption>The imports between the TypeScript modules of this library, the most imported
in bold.</figcaption>
</figure>

</div>

## Why Label Anything

<div class="grid cards la-why" markdown>

-   :material-shield-check-outline:{ .lg .middle } **What matters stays visible**

    ---

    Say what labels must never cover and what they may cover at a cost. The background can
    be shapes, an SVG or an image. [Avoidance](reference/avoidance.md)

-   :material-sort-variant:{ .lg .middle } **You decide what goes**

    ---

    When not everything fits, your priorities decide which labels stay. The result gives a
    reason for every omission. [Priority](tutorials/priority.md)

-   :material-code-braces:{ .lg .middle } **Every language, one result**

    ---

    One problem format and the same placements in every language and on the command line. [Get started](getting-started/index.md)

-   :material-scale-balance:{ .lg .middle } **Measured against other tools**

    ---

    Tested with widely used labeling tools on the same charts, maps and networks.
    <!-- la:bench teaser --> [Comparison](comparison.md)

</div>

## A few lines of code

The outliers of a scatter plot, labeled. The chart is an image, and a CSV file lists the
points to label ([the tutorial](tutorials/outliers.md)).

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/outliers.py:place"
    ```

=== "JavaScript"

    ```js
    --8<-- "examples/tutorials/js/outliers.mjs:place"
    ```

=== "Java"

    ```java
    --8<-- "examples/tutorials/java/Outliers.java:place"
    ```

=== "C"

    ```c
    --8<-- "examples/tutorials/c/outliers.c:place"
    ```

=== "Go"

    ```go
    --8<-- "examples/tutorials/go/outliers/main.go:place"
    ```

=== "CLI"

    ```sh
    --8<-- "examples/tutorials/cli/outliers.sh:place"
    ```

## Where next

* [Gallery](gallery.md): more charts, photographs, networks, maps and animations.
* [Get started](getting-started/index.md): install it and place the first labels.
* [Tutorials](tutorials/index.md): one task each, with its code.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
* [Playground](https://fabian-beck.github.io/label-anything/playground/): try every option
  on ready-made scenes, in the browser.
