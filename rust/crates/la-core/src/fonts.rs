//! The bundled fonts.

use la_text::FontBook;
use std::sync::{Arc, OnceLock};

/// The bundled font book (parsed once).
pub fn bundled_fonts() -> &'static Arc<FontBook> {
    static B: OnceLock<Arc<FontBook>> = OnceLock::new();
    B.get_or_init(|| Arc::new(FontBook::with_bundled()))
}
