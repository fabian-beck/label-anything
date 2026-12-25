# label-anything-render

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

The debug overlay of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams, as SVG: placed labels, leaders,
candidates, a cost heatmap per class, the shapes of the items, and the omitted labels
with their reasons. Each layer is an SVG group. What they show: [debug
overlay](https://fabian-beck.github.io/label-anything/tutorials/debugging/#the-debug-overlay).

To place labels and draw the overlay, use the crate
[`label-anything`](https://crates.io/crates/label-anything) with `output.debug_svg` or
`label_anything::render_svg`. It exports this crate as `label_anything::render`.

MIT License.
