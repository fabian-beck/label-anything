/**
 * Everything the root entry point brings along.
 *
 * @module
 */

import { backdropLuma, decode, decodeSource, process, rgbaFromBase64 } from "@label-anything/raster";
import { bundledFontBook } from "@label-anything/text";
import type { Backends } from "./backends.js";
import { BUILTIN_SVG } from "./svg-backend.js";

export const BUILTIN: Backends = {
  svg: BUILTIN_SVG,
  raster: { backdropLuma, decode, decodeSource, process, rgbaFromBase64 },
  fontBook: bundledFontBook,
};
