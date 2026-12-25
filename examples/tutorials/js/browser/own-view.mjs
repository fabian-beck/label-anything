// Labels over a view of your own that pans and zooms (docs/reference/javascript.md).
// Checked by ../browser-checks.mjs.
// --8<-- [start:view]
import {
  inView, marksMargin, Overlay, resolveFont,
} from "@label-anything/extras";

// container: the element around your canvas; view: { x, y, k }, as in d3-zoom
export function labelView(container, places, view, engine) {
  const overscan = 100;    // px beyond the view, about the width of a label
  const size = () => [container.clientWidth, container.clientHeight];
  const at = (d) => [d.x * view.k + view.x, d.y * view.k + view.y];
  return new Overlay({
    container,
    size,
    overscan,
    font: resolveFont({ family: "Arial, sans-serif", size: 12 }),
    render: { halo: "white", fill: "#222" },
    options: { engine, preset: "map" },    // the options of all helpers
    viewKey: () => view.k,    // stays the same while the view only pans
    collect: () => places    // the items in and around the view
      .map((d) => ({ d, p: at(d) }))
      .filter(({ p }) => inView(p[0], p[1], ...size(), marksMargin(overscan)))
      .map(({ d, p: [x, y] }) => ({
        id: d.id, x, y,
        mark: { shape: "circle", r: 3 },
        label: { type: "text", text: d.name },
        extras: { priority: d.population },
      })),
    positions: () => new Map(places.map((d) => [d.id, at(d)])),
  });
}

// whenever the view changes: move the labels along, and solve for the new view
export function viewChanged(overlay) {
  overlay.follow();
  overlay.update();
}

// when the movement ends (in d3-zoom: "end"): a last solve
export function viewAtRest(overlay) {
  overlay.settle();
}
// --8<-- [end:view]
