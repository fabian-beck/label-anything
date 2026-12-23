// The lean entry point (docs/reference/javascript.md). Checked by ../browser-checks.mjs.
// --8<-- [start:lean]
import { place } from "@label-anything/core/lean";
import { canvasMeasure } from "@label-anything/extras";

const measure = canvasMeasure();   // the page's fonts, measured with a canvas
export const placeLean = (problem, options) => place(problem, { measure, ...options });
// --8<-- [end:lean]
