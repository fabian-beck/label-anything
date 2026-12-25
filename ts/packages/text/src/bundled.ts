import { decodeBase64 } from "./base64.js";
import { FontBook } from "./book.js";
import { Font } from "./font.js";
import { NOTO_SANS_BOLD_BASE64, NOTO_SANS_REGULAR_BASE64 } from "./generated/fonts.js";

/** The bundled fonts used so far, by weight. */
const loaded = new Map<number, Font>();

function load(weight: number, base64: string): Font {
  let font = loaded.get(weight);
  if (font === undefined) loaded.set(weight, (font = Font.fromBytes(decodeBase64(base64))));
  return font;
}

/**
 * A book with the bundled Noto Sans subset (Latin, Greek, Cyrillic; metrics only) as the
 * families `"default"` and `"Noto Sans"`, weights 400 and 700, upright (Rust
 * `FontBook::with_bundled`; a function of its own here, so that a bundler can leave the
 * fonts out). A font is parsed when first used, once for all books.
 */
export function bundledFontBook(): FontBook {
  const book = FontBook.empty();
  for (const [weight, base64] of [[400, NOTO_SANS_REGULAR_BASE64], [700, NOTO_SANS_BOLD_BASE64]] as const) {
    book.add(() => load(weight, base64), ["default", "Noto Sans"].map((family) => ({ family, weight, italic: false })));
  }
  return book;
}
