//! The bundled fonts.

use la_text::FontBook;
use std::sync::OnceLock;

/// The bundled font book (parsed once).
pub fn bundled_fonts() -> &'static FontBook {
    static B: OnceLock<FontBook> = OnceLock::new();
    B.get_or_init(FontBook::with_bundled)
}
