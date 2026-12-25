/**
 * @label-anything/extras — Label Anything helpers for visualization libraries.
 *
 * Library adapters live in subpath modules so that each pulls in only what it needs:
 * `@label-anything/extras/d3`, `/vega`, `/plot`, `/leaflet`, `/maplibre`, `/cytoscape`,
 * `/sigma` and `/worker`. This entry point exports the shared building blocks.
 */
export { LatestRunner, resolveEngine, setDefaultEngine, type AnyEngine, type AsyncEngine, type Engine, type Solve } from "./engine.js";
export { canvasMeasure, cssFont, type CssFont, type MeasureFn } from "./measure.js";
export { buildProblem, inView, lineAnchor, lineInView, lineMiddle, marksMargin, resolveFont, resolveOverscan, usableLine, type FontOptions, type Item, type Label, type LabelOptions, type LeaderStyle, type LineAnchor, type Mark, type Overscan } from "./options.js";
export { followAnchors, leaderPath, renderLabels, type RenderOptions } from "./render.js";
export { LabelMemory, moveLabel, type Anchor, type Anchors, type Pin } from "./stable.js";
export { LabelMotion, type MotionFrame, type MotionOptions } from "./motion.js";
export { Overlay, type OverlayConfig, type OverlayItem, type Places } from "./overlay.js";
export { snapshotSvg, type SnapshotOptions, type SvgSnapshot } from "./svg.js";
