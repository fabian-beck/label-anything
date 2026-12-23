/**
 * What only some problems need: the bundled fonts, SVG and raster backgrounds. An entry point
 * hands them to the solve, so that `lean.ts` can leave them out of a page (TypeScript only;
 * docs/reference/javascript.md).
 *
 * @module
 */

import type { backdropLuma, decode, decodeSource, process, rgbaFromBase64 } from "@label-anything/raster";
import { FontBook } from "@label-anything/text";
import type { SvgBackend } from "./env.js";

export interface RasterBackend {
  decode: typeof decode;
  decodeSource: typeof decodeSource;
  rgbaFromBase64: typeof rgbaFromBase64;
  process: typeof process;
  backdropLuma: typeof backdropLuma;
}

export interface Backends {
  svg: SvgBackend | null;
  raster: RasterBackend | null;
  /** The bundled fonts in a book of their own (fonts may be added); empty without them. */
  fontBook(): FontBook;
}

/** The entry point without any of them. */
export const NO_BACKENDS: Backends = { svg: null, raster: null, fontBook: () => FontBook.empty() };
