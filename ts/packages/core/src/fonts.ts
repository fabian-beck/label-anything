/**
 * The bundled fonts; port of `rust/crates/la-core/src/fonts.rs`.
 *
 * @module
 */

import { FontBook } from "@label-anything/text";

let BUNDLED: FontBook | null = null;

/** The bundled font book (parsed once). */
export function bundledFonts(): FontBook {
  BUNDLED ??= FontBook.withBundled();
  return BUNDLED;
}
