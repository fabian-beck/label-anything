// Labels over a view of your own that pans and zooms (docs/reference/javascript.md).
// Checked by ../browser-checks.mjs.
// --8<-- [start:view]
import { inView, marksMargin, Overlay, resolveFont } from "@label-anything/extras";

// view: { x, y, k }, as in d3-zoom; container: the element around your canvas
export function labelView(container, places, view, engine) {
  const overscan = 100;                              // px beyond the view, about a label's width
  const size = () => [container.clientWidth, container.clientHeight];
  const at = (d) => [d.x * view.k + view.x, d.y * view.k + view.y];
  return new Overlay({
    container,
    font: resolveFont({ family: "Arial, sans-serif", size: 12 }),
    options: { engine, preset: "map" },              // the options every helper has
    render: { halo: "white", fill: "#222" },         // else the text has the page's colour
    size,
    overscan,
    viewKey: () => view.k,                           // the same key: the view only panned
    collect: () => places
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

// whenever the view changes: the labels follow at once, and the next solve places new ones
export function viewChanged(overlay) {
  overlay.follow();
  overlay.update();
}

// when the movement ends (d3-zoom: "end"): what is left to change, in one transition
export function viewAtRest(overlay) {
  overlay.settle();
}
// --8<-- [end:view]
