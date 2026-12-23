import { decodeBase64 } from "./base64.js";
import { FontBook } from "./book.js";
import { Font } from "./font.js";
import { NOTO_SANS_BOLD_BASE64, NOTO_SANS_REGULAR_BASE64 } from "./generated/fonts.js";

let bundled: [weight: number, font: Font][] | undefined;

/**
 * A book with the bundled Noto Sans subset (Latin, Greek, Cyrillic; metrics only) as the
 * families `"default"` and `"Noto Sans"`, weights 400 and 700, upright (Rust
 * `FontBook::with_bundled`; a function of its own here, so that a bundler can leave the
 * fonts out).
 */
export function bundledFontBook(): FontBook {
  bundled ??= [
    [400, Font.fromBytes(decodeBase64(NOTO_SANS_REGULAR_BASE64))],
    [700, Font.fromBytes(decodeBase64(NOTO_SANS_BOLD_BASE64))],
  ];
  const book = FontBook.empty();
  for (const [weight, font] of bundled) {
    book.add(font, ["default", "Noto Sans"].map((family) => ({ family, weight, italic: false })));
  }
  return book;
}
