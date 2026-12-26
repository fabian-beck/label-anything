//! Fonts: loading, vertical metrics and text measurement.

use std::borrow::Cow;

use crate::cmap::CharMap;
use crate::kern::Kerning;
use crate::reader::{Parsed, Reader};
use crate::unicode::{is_ignorable, needs_complex_shaping};
use crate::TextError;

/// A parsed font, holding everything simple shaping needs (spec §5.2).
///
/// Parsing happens once in [`Font::from_bytes`]: advances, the character map and the
/// pair-kerning lookups are flattened into lookup tables, so measuring is allocation-free
/// for short strings.
pub struct Font {
    units_per_em: u16,
    ascender: i16,
    descender: i16,
    line_gap: i16,
    advances: Vec<u16>,
    /// Vertical extent (yMin, yMax) of every glyph's outline (spec §5.2); `None` for a font
    /// that does not say it.
    vbounds: Option<Vec<(i16, i16)>>,
    cmap: CharMap,
    kerning: Kerning,
    /// The sfnt bytes, kept for full shaping.
    #[cfg(feature = "shaping")]
    data: Cow<'static, [u8]>,
}

/// Which shaper measures a text (`text.shaping` of the problem).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Shaping {
    /// Simple shaping only: identical in every implementation.
    Simple,
    /// Full OpenType shaping (rustybuzz); simple shaping without the `shaping` feature.
    Full,
    /// Full shaping for texts that [need it](needs_complex_shaping), simple otherwise.
    #[default]
    Auto,
}

fn tag(name: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*name)
}

fn invalid(message: impl Into<String>) -> TextError {
    TextError::InvalidFont(message.into())
}

/// The table directory of an sfnt (TrueType, OpenType/CFF, or the first font of a
/// collection).
struct Tables<'a> {
    data: &'a [u8],
    /// (tag, offset, length)
    records: Vec<(u32, u32, u32)>,
}

impl<'a> Tables<'a> {
    fn parse(data: &'a [u8]) -> Result<Tables<'a>, TextError> {
        let r = Reader::new(data);
        let too_short = |_| invalid("the data is too short to be a font");
        let mut start = 0;
        if r.u32(0).map_err(too_short)? == tag(b"ttcf") {
            if r.u32(8).map_err(too_short)? == 0 {
                return Err(invalid("the font collection is empty"));
            }
            start = r.u32(12).map_err(too_short)? as usize;
        }
        let flavor = r.u32(start).map_err(too_short)?;
        if ![0x0001_0000, tag(b"true"), tag(b"OTTO")].contains(&flavor) {
            return Err(invalid("not a TrueType/OpenType font"));
        }
        let records = (|| -> Parsed<Vec<(u32, u32, u32)>> {
            let count = usize::from(r.u16(start + 4)?);
            r.check_array(start + 12, count, 16)?;
            (0..count)
                .map(|i| {
                    let at = start + 12 + 16 * i;
                    Ok((r.u32(at)?, r.u32(at + 8)?, r.u32(at + 12)?))
                })
                .collect()
        })()
        .map_err(too_short)?;
        Ok(Tables { data, records })
    }

    /// The first table with this tag; `None` if absent or outside the data.
    fn get(&self, name: &[u8; 4]) -> Option<Reader<'a>> {
        let &(_, offset, length) = self.records.iter().find(|record| record.0 == tag(name))?;
        Reader::new(self.data)
            .slice(offset as usize, length as usize)
            .ok()
    }

    fn required(&self, name: &[u8; 4]) -> Result<Reader<'a>, TextError> {
        self.get(name)
            .ok_or_else(|| invalid(format!("missing '{}' table", String::from_utf8_lossy(name))))
    }
}

fn malformed(name: &str) -> impl Fn(crate::reader::Malformed) -> TextError + '_ {
    move |_| invalid(format!("malformed '{name}' table"))
}

impl Font {
    /// Loads a TrueType or OpenType (CFF) font, the first font of a TrueType collection, or
    /// (with the `woff2` feature) a WOFF2 font. WOFF 1.0 is not supported.
    pub fn from_bytes(data: Vec<u8>) -> Result<Font, TextError> {
        match data.get(..4) {
            Some(b"wOF2") => Self::from_woff2(&data),
            Some(b"wOFF") => Err(TextError::Unsupported(
                "WOFF 1.0 fonts are not supported; use TTF, OTF or WOFF2".into(),
            )),
            _ => Self::parse(Cow::Owned(data)),
        }
    }

    #[cfg(feature = "woff2")]
    fn from_woff2(data: &[u8]) -> Result<Font, TextError> {
        let sfnt = wuff::decompress_woff2(data)
            .map_err(|_| invalid("the WOFF2 data cannot be decoded"))?;
        Self::parse(Cow::Owned(sfnt))
    }

    #[cfg(not(feature = "woff2"))]
    fn from_woff2(_: &[u8]) -> Result<Font, TextError> {
        Err(TextError::Unsupported(
            "WOFF2 fonts need the `woff2` feature of label-anything; use TTF or OTF".into(),
        ))
    }

    /// Loads a font embedded in the binary (no copy).
    #[cfg(feature = "bundled-font")]
    pub(crate) fn from_static(data: &'static [u8]) -> Result<Font, TextError> {
        Self::parse(Cow::Borrowed(data))
    }

    fn parse(data: Cow<'static, [u8]>) -> Result<Font, TextError> {
        let tables = Tables::parse(&data)?;
        let head = tables.required(b"head")?;
        let units_per_em = head.u16(18).map_err(malformed("head"))?;
        if !(16..=16384).contains(&units_per_em) {
            return Err(invalid(format!(
                "unitsPerEm {units_per_em} is outside 16..=16384"
            )));
        }
        let num_glyphs = tables
            .required(b"maxp")?
            .u16(4)
            .map_err(malformed("maxp"))?;
        if num_glyphs == 0 {
            return Err(invalid("the font has no glyphs"));
        }
        let hhea = tables.required(b"hhea")?;
        let hhea_values =
            (|| -> Parsed<_> { Ok((hhea.i16(4)?, hhea.i16(6)?, hhea.i16(8)?, hhea.u16(34)?)) })();
        let (mut ascender, mut descender, mut line_gap, long_metrics) =
            hhea_values.map_err(malformed("hhea"))?;
        // OS/2 typo metrics replace hhea when fsSelection bit 7 (USE_TYPO_METRICS) is set.
        if let Some(os2) = tables.get(b"OS/2") {
            let typo = (|| -> Parsed<_> {
                Ok((os2.u16(62)?, (os2.i16(68)?, os2.i16(70)?, os2.i16(72)?)))
            })();
            if let Ok((selection, metrics)) = typo {
                if selection & 0x0080 != 0 {
                    (ascender, descender, line_gap) = metrics;
                }
            }
        }
        let advances = Self::parse_advances(tables.required(b"hmtx")?, long_metrics, num_glyphs)?;
        let vbounds = match tables.get(b"LAvb") {
            Some(t) => Self::parse_vbounds(t, num_glyphs),
            None => Self::outline_vbounds(&tables, head, num_glyphs),
        };
        let cmap = CharMap::parse(tables.required(b"cmap")?, num_glyphs)
            .map_err(malformed("cmap"))?
            .ok_or_else(|| invalid("no Unicode 'cmap' subtable of format 4 or 12"))?;
        let kerning = Kerning::parse(
            tables.get(b"GDEF"),
            tables.get(b"GPOS"),
            tables.get(b"kern"),
            num_glyphs,
        );
        Ok(Font {
            units_per_em,
            ascender,
            descender,
            line_gap,
            advances,
            vbounds,
            cmap,
            kerning,
            #[cfg(feature = "shaping")]
            data,
        })
    }

    /// Advance of every glyph; glyphs past `numberOfHMetrics` repeat the last advance.
    fn parse_advances(
        hmtx: Reader,
        long_metrics: u16,
        num_glyphs: u16,
    ) -> Result<Vec<u16>, TextError> {
        if long_metrics == 0 {
            return Err(invalid("numberOfHMetrics is 0"));
        }
        let long_metrics = long_metrics.min(num_glyphs);
        let mut advances = (0..usize::from(long_metrics))
            .map(|g| hmtx.u16(4 * g))
            .collect::<Parsed<Vec<u16>>>()
            .map_err(malformed("hmtx"))?;
        let last = advances[advances.len() - 1];
        advances.resize(usize::from(num_glyphs), last);
        Ok(advances)
    }

    /// `yMin` and `yMax` in the headers of the TrueType outlines (`glyf`), both 0 for a glyph
    /// without one; `None` when the font has other outlines or the tables are cut off.
    fn outline_vbounds(tables: &Tables, head: Reader, num_glyphs: u16) -> Option<Vec<(i16, i16)>> {
        let (loca, glyf) = (tables.get(b"loca")?, tables.get(b"glyf")?);
        let long = head.i16(50).ok()? != 0;
        let offset = |g: usize| match long {
            true => loca.u32(4 * g).map(|o| o as usize),
            false => loca.u16(2 * g).map(|o| 2 * usize::from(o)),
        };
        let mut end = offset(0).ok()?;
        (0..usize::from(num_glyphs))
            .map(|g| {
                let start = end;
                end = offset(g + 1).ok()?;
                if end <= start {
                    return Some((0, 0));
                }
                Some((glyf.i16(start + 4).ok()?, glyf.i16(start + 8).ok()?))
            })
            .collect()
    }

    /// The `LAvb` table of the bundled metrics fonts, which have no outlines: version 1,
    /// `numGlyphs` as in `maxp`, then `(yMin, yMax)` per glyph (int16, font units). Anything
    /// else is ignored.
    fn parse_vbounds(t: Reader, num_glyphs: u16) -> Option<Vec<(i16, i16)>> {
        if t.u16(0).ok()? != 1 || t.u16(2).ok()? != num_glyphs {
            return None;
        }
        (0..usize::from(num_glyphs))
            .map(|g| Some((t.i16(4 + 4 * g).ok()?, t.i16(6 + 4 * g).ok()?)))
            .collect()
    }

    /// The ink of `text` under simple shaping (spec §5.2): the smallest `yMin` and the
    /// largest `yMax` (font units, y up) of the glyphs its code points map to, glyphs
    /// without outline (`yMin = yMax`) aside. `None` when the font has no glyph bounds or
    /// no glyph of the text has an outline.
    pub fn ink_units(&self, text: &str) -> Option<(i32, i32)> {
        self.ink_of(self.glyphs(text).map(|g| (g, 0)))
    }

    /// [`Font::ink_units`] of `text` under full shaping: of the glyphs the shaper chooses,
    /// each moved by its vertical offset. Equals [`Font::ink_units`] where
    /// [`Font::width_shaped`] equals [`Font::width`].
    pub fn ink_units_shaped(&self, text: &str) -> Option<(i32, i32)> {
        #[cfg(feature = "shaping")]
        if let Some(run) = self.shape(text) {
            let glyphs = run.glyph_infos().iter().zip(run.glyph_positions());
            return self.ink_of(glyphs.map(|(g, p)| (g.glyph_id as u16, p.y_offset)));
        }
        self.ink_units(text)
    }

    /// The ink of glyphs with their vertical offsets.
    fn ink_of(&self, glyphs: impl Iterator<Item = (u16, i32)>) -> Option<(i32, i32)> {
        let bounds = self.vbounds.as_ref()?;
        glyphs
            .filter_map(|(g, dy)| {
                let &(y0, y1) = bounds.get(usize::from(g))?;
                (y0 != y1).then_some((i32::from(y0) + dy, i32::from(y1) + dy))
            })
            .reduce(|(a, b), (y0, y1)| (a.min(y0), b.max(y1)))
    }

    /// The cells of the glyphs of `text` at `size` px under simple shaping (spec §5.2), one
    /// per code point whose glyph has an outline, in order: `(x0, x1, up, down)`, the cell
    /// spanning from `x0`, the width of the code points before it, to `x1`, the width
    /// through it, and from `up` above the baseline to `down` below it (its glyph's `yMax`
    /// and `−yMin`, in px as [`Font::width`] scales). `None` when the font has no glyph
    /// bounds. What the text draws lies in their convex hull, but for the rare overhang of
    /// a glyph beyond its advance.
    pub fn ink_cells(&self, text: &str, size: f64) -> Option<Vec<(f64, f64, f64, f64)>> {
        let bounds = self.vbounds.as_ref()?;
        let measured = crate::MeasuredText::new(self, text);
        let upm = f64::from(self.units_per_em);
        let mut cells = Vec::new();
        for (k, c) in text.chars().enumerate() {
            let (y0, y1) = bounds[usize::from(self.glyph(c))];
            if y0 == y1 || is_ignorable(c) {
                continue;
            }
            cells.push((
                measured.width(0, k, size),
                measured.width(0, k + 1, size),
                f64::from(y1) * size / upm,
                -f64::from(y0) * size / upm,
            ));
        }
        Some(cells)
    }

    /// Font design units per em (`head.unitsPerEm`).
    pub fn units_per_em(&self) -> u16 {
        self.units_per_em
    }

    /// Ascender in font units: `hhea.ascender`, or `OS/2.sTypoAscender` when the font sets
    /// USE_TYPO_METRICS (spec §5.2).
    pub fn ascender(&self) -> i16 {
        self.ascender
    }

    /// Descender in font units, **negative** below the baseline as stored in the font
    /// (`hhea.descender` or `OS/2.sTypoDescender`). The spec's descent is `−descender`.
    pub fn descender(&self) -> i16 {
        self.descender
    }

    /// Line gap in font units (`hhea.lineGap` or `OS/2.sTypoLineGap`).
    pub fn line_gap(&self) -> i16 {
        self.line_gap
    }

    #[inline]
    pub(crate) fn glyph(&self, c: char) -> u16 {
        self.cmap.glyph(u32::from(c))
    }

    /// The glyphs of simple shaping (spec §5.2): those of the code points of `text` but for
    /// the ones that take no room.
    fn glyphs<'t>(&'t self, text: &'t str) -> impl Iterator<Item = u16> + 't {
        text.chars()
            .filter(|&c| !is_ignorable(c))
            .map(|c| self.glyph(c))
    }

    /// Whether the font maps a code point to a glyph; one it does not map is measured as
    /// glyph 0, the empty box.
    pub fn has_glyph(&self, c: char) -> bool {
        self.glyph(c) != 0
    }

    /// The `hmtx` advance of a glyph, in font units.
    #[inline]
    pub(crate) fn glyph_advance(&self, glyph: u16) -> i64 {
        i64::from(self.advances[usize::from(glyph)])
    }

    pub(crate) fn kerning(&self) -> &Kerning {
        &self.kerning
    }

    /// Simple shaping (spec §5.2): the sum of the `hmtx` advances of the glyphs the code
    /// points map to (unmapped → glyph 0; none for those that take no room, such as a soft
    /// hyphen) plus all pair-kerning adjustments, in font units.
    pub fn advance_units(&self, text: &str) -> i64 {
        let advance = |g: u16| i64::from(self.advances[usize::from(g)]);
        if self.kerning.is_empty() {
            return self.glyphs(text).map(advance).sum();
        }
        const STACK: usize = 128;
        let mut stack = [0u16; STACK];
        let mut heap = Vec::new();
        let buffer: &mut [u16] = if text.len() <= STACK {
            &mut stack
        } else {
            heap.resize(text.len(), 0);
            &mut heap
        };
        let mut total = 0;
        let mut n = 0;
        for g in self.glyphs(text) {
            buffer[n] = g;
            n += 1;
            total += advance(g);
        }
        total + self.kerning.adjustment(&buffer[..n])
    }

    /// Width of `text` at `size` px with simple shaping:
    /// `advance_units(text) as f64 * size / units_per_em as f64`, in exactly this order, so
    /// the result is bit-identical in every implementation.
    pub fn width(&self, text: &str, size: f64) -> f64 {
        self.advance_units(text) as f64 * size / f64::from(self.units_per_em)
    }

    /// Width of `text` at `size` px with full OpenType shaping (rustybuzz, default
    /// features, so `kern` is on), scaled like [`Font::width`]. Equals [`Font::width`]
    /// without the `shaping` feature or if rustybuzz cannot read the font.
    pub fn width_shaped(&self, text: &str, size: f64) -> f64 {
        #[cfg(feature = "shaping")]
        if let Some(run) = self.shape(text) {
            let advances = run.glyph_positions().iter().map(|p| i64::from(p.x_advance));
            return advances.sum::<i64>() as f64 * size / f64::from(self.units_per_em);
        }
        self.width(text, size)
    }

    /// `text` shaped by rustybuzz; `None` if it cannot read the font.
    #[cfg(feature = "shaping")]
    fn shape(&self, text: &str) -> Option<rustybuzz::GlyphBuffer> {
        let face = rustybuzz::Face::from_slice(&self.data, 0)?;
        let mut buffer = rustybuzz::UnicodeBuffer::new();
        buffer.push_str(text);
        Some(rustybuzz::shape(&face, &[], buffer))
    }

    /// Width of `text` at `size` px with the given shaping mode.
    pub fn measure(&self, text: &str, size: f64, shaping: Shaping) -> f64 {
        let full = match shaping {
            Shaping::Simple => false,
            Shaping::Full => true,
            Shaping::Auto => needs_complex_shaping(text),
        };
        if full {
            self.width_shaped(text, size)
        } else {
            self.width(text, size)
        }
    }
}

impl std::fmt::Debug for Font {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Font")
            .field("units_per_em", &self.units_per_em)
            .field("ascender", &self.ascender)
            .field("descender", &self.descender)
            .field("line_gap", &self.line_gap)
            .field("num_glyphs", &self.advances.len())
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REGULAR: &[u8] = include_bytes!("../assets/NotoSans-Regular.metrics.ttf");

    #[test]
    fn metrics_and_simple_shaping() {
        let font = Font::from_bytes(REGULAR.to_vec()).unwrap();
        assert_eq!(
            (
                font.units_per_em(),
                font.ascender(),
                font.descender(),
                font.line_gap()
            ),
            (1000, 1069, -293, 0)
        );
        assert_eq!(font.advance_units(""), 0);
        // what takes no room does not come between the letters around it
        assert_eq!(font.measure("A\u{200B}V", 1000.0, Shaping::Simple), 1199.0);
        let long = "The quick brown fox jumps over the lazy dog. ".repeat(20);
        assert_eq!(
            font.advance_units(&long),
            20 * font.advance_units(&long[..45])
        );
    }

    #[test]
    fn ink_cells_cover_the_glyphs_with_outlines() {
        let font = Font::from_bytes(REGULAR.to_vec()).unwrap();
        let cells = font.ink_cells("Pa is", 10.0).unwrap();
        // the space has no outline; the cells run from the start to the width of the text
        assert_eq!(cells.len(), 4);
        assert_eq!(cells[0].0, 0.0);
        assert_eq!(cells[1].0, cells[0].1);
        assert_eq!(cells[3].1, font.width("Pa is", 10.0));
        assert_eq!(cells[2].0, font.width("Pa ", 10.0));
        // a capital and the dot of the "i" reach higher than the "a" and the "s"
        let (_, _, up_p, down_p) = cells[0];
        assert!(up_p > cells[1].2 && cells[2].2 > cells[3].2);
        assert_eq!((up_p, down_p), (7.14, -0.0));
        assert_eq!(
            cells[2].2,
            f64::from(font.ink_units("i").unwrap().1) * 10.0 / 1000.0
        );
    }

    /// Reference values: HarfBuzz (uharfbuzz 0.56.3) with default features.
    #[cfg(feature = "shaping")]
    #[test]
    fn full_shaping_matches_harfbuzz() {
        let font = Font::from_bytes(REGULAR.to_vec()).unwrap();
        for (text, units) in [
            ("Hello, World", 5755.0),
            ("A\u{200B}V", 1199.0),
            ("x \u{2264} y \u{2260} z", 3721.0),
            ("co\u{AD}op", 2305.0),
        ] {
            assert_eq!(font.width_shaped(text, 1000.0), units, "{text:?}");
        }
        // (simple shaping does not split "\u{2260}" into two glyphs)
        let unequal = "x \u{2260} z";
        assert_eq!(
            font.measure(unequal, 1000.0, Shaping::Auto),
            font.width(unequal, 1000.0)
        );
        assert_ne!(
            font.measure(unequal, 1000.0, Shaping::Full),
            font.width(unequal, 1000.0)
        );
        let hebrew = "\u{5E9}\u{5DC}\u{5D5}\u{5DD}";
        assert_eq!(
            font.measure(hebrew, 12.0, Shaping::Auto),
            font.width_shaped(hebrew, 12.0)
        );
    }

    #[cfg(not(feature = "shaping"))]
    #[test]
    fn full_shaping_falls_back_to_simple() {
        let font = Font::from_bytes(REGULAR.to_vec()).unwrap();
        assert_eq!(
            font.width_shaped("x \u{2260} z", 1000.0),
            font.width("x \u{2260} z", 1000.0)
        );
    }
}
