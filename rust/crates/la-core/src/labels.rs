//! Label measurement and label variants (spec §5.1–5.4).

use crate::env::{Env, TextMetrics};
use crate::geom::polygon::{self, convex_hull};
use crate::geom::{Rect, P};
use crate::math::{clampf, maxf, minf, sign_eps};
use crate::model::{
    FixedKind, FontSel, Item, LabelShape, LabelSpec, PartSpec, TextAlign, TextSpec, Truncate,
    WrapSpec,
};
use crate::units::Length;
use crate::validate::Issue;
use la_text::{FontBook, FontId, WrapOptions};
use std::cell::RefCell;
use std::sync::{Arc, LazyLock};

/// Load the font files referenced by the items into a font book (bundled fonts first).
/// Returns `None` when no item references a font file. Font families named `default` that
/// carry a file are renamed so they never shadow the bundled font for other labels.
/// `problem`: the problem of the model, for the pointers of errors.
pub fn user_fonts(
    model: &mut crate::model::Model,
    problem: &serde_json::Value,
    env: &dyn Env,
) -> Result<Option<Arc<FontBook>>, (String, String)> {
    use crate::model::{LabelSpec, PartSpec};
    let mut book: Option<FontBook> = None;
    let items = &problem["items"];
    let mut loaded: Vec<(Arc<str>, String)> = Vec::new(); // (file, family)
    for item in &mut model.items {
        let crate::model::Item {
            input: i,
            font,
            label,
            ..
        } = item;
        let mut fonts: Vec<&mut FontSel> = vec![font];
        match label {
            LabelSpec::Text(t) => fonts.push(&mut t.font),
            LabelSpec::Composite { parts, .. } => {
                for p in parts.iter_mut() {
                    if let PartSpec::Text(t) = p {
                        fonts.push(&mut t.font);
                    }
                }
            }
            _ => {}
        }
        for f in fonts {
            let Some(file) = f.file.clone() else { continue };
            let unnamed = f.family.eq_ignore_ascii_case("default");
            let known = loaded
                .iter()
                .find(|(fl, fam)| *fl == file && (unnamed || fam.eq_ignore_ascii_case(&f.family)));
            if let Some((_, fam)) = known {
                f.family = fam.clone();
                continue;
            }
            let ptr = font_ptr(&items[*i], *i, "file", &file);
            let bytes = font_bytes(&file, env).map_err(|e| (ptr.clone(), e))?;
            let family = if unnamed {
                format!("user-font-{}", loaded.len())
            } else {
                f.family.clone()
            };
            let b = book.get_or_insert_with(FontBook::with_bundled);
            b.register(&family, f.weight, f.italic, bytes)
                .map_err(|e| (ptr, e.to_string()))?;
            f.family = family.clone();
            loaded.push((file, family));
        }
    }
    Ok(book.map(Arc::new))
}

/// The content of a `font.file`: a path or a data URL.
pub fn font_bytes(file: &str, env: &dyn Env) -> Result<Vec<u8>, String> {
    if file.starts_with("data:") {
        crate::model::data_url_bytes(file).ok_or_else(|| "invalid data URL".to_string())
    } else {
        env.read_file(file)
    }
}

/// Where `item`, number `i`, gets a font from whose field `key` is `value`: the `font` of
/// its label or of a composite part, else `defaults.font`.
fn font_ptr(item: &serde_json::Value, i: usize, key: &str, value: &str) -> String {
    let field = format!("/font/{key}");
    let names = |v: &serde_json::Value| v.pointer(&field).and_then(|f| f.as_str()) == Some(value);
    if item.get("label").is_some_and(names) {
        return format!("/items/{i}/label{field}");
    }
    let parts = item.pointer("/label/parts").and_then(|p| p.as_array());
    match parts.and_then(|p| p.iter().position(names)) {
        Some(k) => format!("/items/{i}/label/parts/{k}{field}"),
        None => format!("/defaults{field}"),
    }
}

/// What leaders keep from the letters of other labels, in em of the label (spec §7).
const INK_GAP: f64 = 0.05;

/// Text measurement with the host callback first, then the font book.
pub struct Measurer<'a> {
    pub fonts: &'a Arc<FontBook>,
    pub env: &'a dyn Env,
    /// "auto" | "simple" | "full"
    pub shaping: &'a str,
    /// The fonts found so far, by family, weight and style.
    found: RefCell<Vec<(String, u16, bool, FontId)>>,
}

impl<'a> Measurer<'a> {
    pub fn new(fonts: &'a Arc<FontBook>, env: &'a dyn Env, shaping: &'a str) -> Self {
        Measurer {
            fonts,
            env,
            shaping,
            found: RefCell::new(Vec::new()),
        }
    }

    /// The font of the book for `font` ([`FontBook::resolve`], once per font).
    fn font_id(&self, font: &FontSel) -> FontId {
        let mut found = self.found.borrow_mut();
        let same = |f: &&(String, u16, bool, FontId)| {
            f.1 == font.weight && f.2 == font.italic && f.0 == font.family
        };
        if let Some(f) = found.iter().find(same) {
            return f.3;
        }
        let id = self.fonts.resolve(&font.family, font.weight, font.italic);
        found.push((font.family.clone(), font.weight, font.italic, id));
        id
    }

    fn font(&self, font: &FontSel) -> &'a la_text::Font {
        self.fonts.font(self.font_id(font))
    }

    /// Whether `text` is measured with full shaping: shaping `full`, or `auto` for a text
    /// with complex scripts.
    fn full_shaping(&self, text: &str) -> bool {
        match self.shaping {
            "full" => true,
            "auto" => la_text::needs_complex_shaping(text),
            _ => false,
        }
    }

    /// The host's measurement of `text`, if it has one (the description of the font is
    /// built for a host that measures only).
    fn host(&self, font: &FontSel, scale: f64, text: &str) -> Option<TextMetrics> {
        if !self.env.has_measure_callback() {
            return None;
        }
        let m = self.env.measure(text, &font.spec(scale))?;
        let finite = [m.width, m.ascent, m.descent].iter().all(|v| v.is_finite());
        assert!(finite, "Env::measure: {m:?} for the text {text:?}");
        Some(m)
    }

    /// Whether the host measures `text`: every line of it, as the layout asks for them.
    fn by_host(&self, font: &FontSel, text: &str) -> bool {
        let spec = font.spec(1.0);
        let mut lines = text
            .split('\n')
            .map(str::trim)
            .filter(|line| !line.is_empty());
        lines.all(|line| self.env.measure(line, &spec).is_some())
    }

    pub fn width(&self, font: &FontSel, scale: f64, text: &str) -> f64 {
        if let Some(m) = self.host(font, scale, text) {
            return m.width;
        }
        let (f, size) = (self.font(font), font.size * scale);
        if self.full_shaping(text) {
            f.width_shaped(text, size)
        } else {
            f.width(text, size)
        }
    }

    /// The measure for wrapping and truncating `text`: `width`, a closure over
    /// [`Measurer::width`], unless that measures every string they produce with simple
    /// shaping — no host measurement, and shaping `simple`, or `auto` for a text without
    /// complex scripts (its lines, prefixes and `…` have none either). Then the font itself,
    /// which measures each candidate line in constant time with identical widths.
    pub fn wrap_measure<'m>(
        &'m self,
        font: &FontSel,
        scale: f64,
        text: &str,
        width: &'m dyn Fn(&str) -> f64,
    ) -> la_text::Measure<'m> {
        let simple = !self.env.has_measure_callback() && !self.full_shaping(text);
        if !simple {
            return la_text::Measure::Callback(width);
        }
        la_text::Measure::Font {
            font: self.font(font),
            size: font.size * scale,
        }
    }

    /// The ink of `text` in px (spec §5.2): how far its glyphs reach above and below the
    /// baseline, when its font has glyph bounds and a glyph of it has an outline; else
    /// `None`. For boxes whose vertical metrics are the font's, not the host's.
    pub fn ink(&self, font: &FontSel, scale: f64, text: &str) -> Option<(f64, f64)> {
        let (f, size) = (self.font(font), font.size * scale);
        let (y0, y1) = if self.full_shaping(text) {
            f.ink_units_shaped(text)?
        } else {
            f.ink_units(text)?
        };
        let upm = f.units_per_em() as f64;
        Some((y1 as f64 * size / upm, -(y0 as f64) * size / upm))
    }

    /// The outline of a text for leaders (spec §7), relative to its box's top left: the
    /// convex hull of the cells of the glyphs of its `lines` ([`la_text::Font::ink_cells`]),
    /// each line from its start (`x_offsets`) on its baseline (`baselines`), grown by
    /// `INK_GAP`. `None` when a line is measured with full shaping, the font has no glyph
    /// bounds, or no glyph has an outline. For text the fonts measure, not the host.
    pub fn text_outline(
        &self,
        font: &FontSel,
        scale: f64,
        lines: &[String],
        baselines: &[f64],
        x_offsets: &[f64],
    ) -> Option<Arc<Ink>> {
        if lines.iter().any(|l| self.full_shaping(l)) {
            return None;
        }
        let size = font.size * scale;
        let (fonts, id) = (Arc::clone(self.fonts), self.font_id(font));
        let (lines, baselines, x_offsets) =
            (lines.to_vec(), baselines.to_vec(), x_offsets.to_vec());
        Some(Arc::new(LazyLock::new(Box::new(move || {
            let f = fonts.font(id);
            let gap = INK_GAP * size;
            let mut corners: Vec<P> = Vec::new();
            for ((line, &base), &x) in lines.iter().zip(&baselines).zip(&x_offsets) {
                for (x0, x1, up, down) in f.ink_cells(line, size)? {
                    let c = Rect::new(x + x0, base - up, x + x1, base + down).inflate(gap);
                    match corners.last_chunk_mut::<2>() {
                        // where two cells meet, only the corners of the taller one count
                        Some([a, b]) if a.x == x + x0 + gap => {
                            if c.y0 < a.y {
                                *a = P::new(c.x0, c.y0);
                            }
                            if c.y1 > b.y {
                                *b = P::new(c.x0, c.y1);
                            }
                        }
                        _ => corners.extend([P::new(c.x0, c.y0), P::new(c.x0, c.y1)]),
                    }
                    corners.extend([P::new(c.x1, c.y0), P::new(c.x1, c.y1)]);
                }
            }
            let hull = convex_hull(&corners);
            (hull.len() >= 3).then(|| hull.into())
        }))))
    }

    /// (ascent, descent) in px, both positive, and whether the host measured them.
    pub fn vmetrics(&self, font: &FontSel, scale: f64) -> (f64, f64, bool) {
        if let Some(m) = self.host(font, scale, "") {
            return (m.ascent, m.descent, true);
        }
        let (f, size) = (self.font(font), font.size * scale);
        let upm = f.units_per_em() as f64;
        (
            f.ascender() as f64 * size / upm,
            -(f.descender() as f64) * size / upm,
            false,
        )
    }
}

/// The outline of a text ([`Measurer::text_outline`]), found when it is first asked for:
/// few labels have a leader through their box. `None`: the text has none.
pub type Ink = LazyLock<Option<Box<[P]>>, Box<dyn FnOnce() -> Option<Box<[P]>> + Send>>;

/// Resolved text of a variant.
#[derive(Clone, Debug, PartialEq)]
pub struct TextLayout {
    pub lines: Vec<String>,
    pub widths: Vec<f64>,
    /// Baseline of each line relative to the box top.
    pub baselines: Vec<f64>,
    /// The left edge of the text block relative to the box's left edge (the padding).
    pub x_offset: f64,
    /// Where each line starts relative to the box's left edge: aligned per `align` within
    /// the widest line (spec §5.1).
    pub x_offsets: Vec<f64>,
    pub align: TextAlign,
    pub font_size: f64,
    pub scale: f64,
    /// "original", "alternative:N", "truncated", "group"
    pub used: String,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartKind {
    Text,
    Icon,
    Box,
}

impl PartKind {
    pub fn name(self) -> &'static str {
        match self {
            PartKind::Text => "text",
            PartKind::Icon => "icon",
            PartKind::Box => "box",
        }
    }
}

/// A part of a composite label, relative to the label box's top-left corner.
#[derive(Clone, Debug, PartialEq)]
pub struct PartLayout {
    pub kind: PartKind,
    pub rect: Rect,
    pub text: Option<TextLayout>,
}

/// How a label lies inside its mark or on its line (spec §6.3): the same for every
/// text of a font and size, whatever its letters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Inner {
    /// Half the height of its text's capitals, from those of the first line to the last
    /// baseline, with the padding; of any other label half the height of its box.
    pub half: f64,
    /// How far a `p` reaches below the baseline (0 without text).
    pub depth: f64,
    /// How far the middle of the box is below the middle of the capitals (0 without text).
    pub drop: f64,
}

impl Inner {
    /// Of a label that lies there by its box, `h` high.
    fn of_box(h: f64) -> Inner {
        Inner {
            half: h * 0.5,
            depth: 0.0,
            drop: 0.0,
        }
    }
}

/// One concrete label shape (spec §5.4).
#[derive(Clone, Debug)]
pub struct Variant {
    /// Box size including padding.
    pub w: f64,
    pub h: f64,
    /// Degradation level: 0 = normal, k = created by ladder step k-1.
    pub level: u8,
    /// Shape penalty (multiplied by `weights.shape`).
    pub penalty: f64,
    pub text: Option<TextLayout>,
    pub parts: Vec<PartLayout>,
    pub shape: LabelShape,
    /// The outline of its text that leaders keep out of (spec §7), relative to the box's
    /// top left ([`Measurer::text_outline`]); `None`: they keep out of the whole box.
    pub ink: Option<Arc<Ink>>,
    pub inner: Inner,
    /// Degradation steps this variant embodies (for `degrade_steps`).
    pub steps: Vec<String>,
    pub scale: f64,
}

impl Variant {
    /// Half the height of the label's inner box, which has to lie inside its mark with
    /// `pad` to spare (spec §6.3): that of its capitals, or more where a descender or the
    /// label's box reaches farther than that.
    pub fn inner_half(&self, pad: f64) -> f64 {
        let i = &self.inner;
        maxf(
            i.half + maxf(i.depth - pad, 0.0),
            self.h * 0.5 + i.drop.abs() - pad,
        )
    }

    pub fn lines(&self) -> usize {
        self.text.as_ref().map(|t| t.lines.len()).unwrap_or(1)
    }

    /// The radius of the corners of the label's shape, and half the width and height of the
    /// box of their centers (a circle is all corner).
    fn corners(&self) -> (f64, f64, f64) {
        let (hw, hh) = (self.w * 0.5, self.h * 0.5);
        match self.shape {
            LabelShape::Circle => (minf(hw, hh), 0.0, 0.0),
            LabelShape::Rounded(r) => {
                let r = clampf(r, 0.0, minf(hw, hh));
                (r, hw - r, hh - r)
            }
            _ => (0.0, hw, hh),
        }
    }

    /// The way from the `nearest` port of a leader in direction `d` to the middle of the
    /// label's box. The port is a corner of the box (a round one is met squarely) or the
    /// middle of a side; on a circle or a polygon it is on the line to the middle.
    pub fn from_port(&self, d: P) -> P {
        if let LabelShape::Polygon(pts) = &self.shape {
            if pts.len() >= 3 {
                let m = P::new(self.w * 0.5, self.h * 0.5);
                return m - polygon::last_crossing(std::slice::from_ref(pts), m, -d);
            }
        }
        let (r, cw, ch) = self.corners();
        let (sx, sy) = (sign_eps(d.x, 1e-9), sign_eps(d.y, 1e-9));
        P::new(d.x * r + sx * cw, d.y * r + sy * ch)
    }

    /// The point of the label's shape in the box `rect` that is closest to `p` outside it.
    pub fn closest_point(&self, rect: &Rect, p: P) -> P {
        match &self.shape {
            LabelShape::Polygon(pts) if pts.len() >= 3 => {
                let o = P::new(rect.x0, rect.y0);
                o + polygon::closest_point(std::slice::from_ref(pts), p - o)
            }
            _ => match self.corners() {
                (0.0, ..) => rect.closest_point(p),
                (r, cw, ch) => {
                    let q = Rect::from_center(rect.center(), cw, ch).closest_point(p);
                    q + (p - q).norm() * r
                }
            },
        }
    }

    /// Whether the label with the box `r` hides what lies in `b` (spec §4.4): `b` is in the
    /// box, and under each line of a text whose row it touches. Beside a shorter line it
    /// stays in view.
    pub fn hides(&self, r: &Rect, b: &Rect) -> bool {
        if !r.contains_rect(b) {
            return false;
        }
        let Some(t) = self.text.as_ref().filter(|t| t.lines.len() > 1) else {
            return true;
        };
        // where the row of line `k` ends: between its descenders and the next line's capitals
        let end = |k: usize| r.y0 + (0.7 * t.baselines[k] + 0.3 * t.baselines[k + 1]);
        (0..t.lines.len()).all(|k| {
            let x0 = r.x0 + (t.x_offsets[k] - t.x_offset);
            let under = Rect::new(x0, r.y0, x0 + (t.widths[k] + 2.0 * t.x_offset), r.y1);
            (k > 0 && b.y1 <= end(k - 1))
                || (k + 1 < t.lines.len() && b.y0 >= end(k))
                || under.contains_rect(b)
        })
    }
}

/// The variant that shrunk variant `vi` was made from by the ladder's `shrink` step: the
/// first at scale 1 with the same text (lines, origin and truncation), or the first at
/// scale 1 of a label without text; `vi` itself when it is not shrunk (spec §6.6, §6.8).
pub fn full_size(variants: &[Variant], vi: usize) -> usize {
    let v = &variants[vi];
    if v.scale >= 1.0 {
        return vi;
    }
    let same_text = |e: &Variant| match (&e.text, &v.text) {
        (Some(a), Some(b)) => a.lines == b.lines && a.used == b.used && a.truncated == b.truncated,
        (None, None) => true,
        _ => false,
    };
    variants
        .iter()
        .position(|e| e.scale == 1.0 && same_text(e))
        .unwrap_or(vi)
}

/// Build a text variant from lines.
fn text_variant(
    m: &Measurer,
    spec: &TextSpec,
    pad: f64,
    scale: f64,
    lines: Vec<String>,
    used: &str,
    truncated: bool,
) -> Variant {
    let (asc, desc, host) = m.vmetrics(&spec.font, scale);
    // the box fits the ink: from the top of the first line's glyphs to the bottom of the
    // last line's, where their bounds are known and the font gives the vertical metrics
    // (spec §5.2)
    let ink = |l: &String| {
        if host {
            None
        } else {
            m.ink(&spec.font, scale, l)
        }
    };
    let first = lines.first().and_then(ink);
    let last = if lines.len() > 1 {
        lines.last().and_then(ink)
    } else {
        first
    };
    let top = first.map_or(asc, |ink| ink.0);
    let bottom = last.map_or(desc, |ink| ink.1);
    let p = pad * scale;
    let (w, h, mut text) = text_block(m, spec, scale, lines, (top, bottom), p);
    text.used = used.to_string();
    text.truncated = truncated;
    let h = h + 2.0 * p;
    let letters = first.and(last).and_then(|_| {
        let ink = |l| m.ink(&spec.font, scale, l);
        Some((ink("H")?.0, ink("p")?.1))
    });
    let inner = letters.map_or(Inner::of_box(h), |(cap, depth)| {
        let base = text.baselines[text.baselines.len() - 1];
        let half = 0.5 * (cap + base - text.baselines[0]);
        Inner {
            half: half + p,
            depth,
            drop: h * 0.5 - (base - half),
        }
    });
    let outline = if host {
        None
    } else {
        m.text_outline(
            &spec.font,
            scale,
            &text.lines,
            &text.baselines,
            &text.x_offsets,
        )
    };
    Variant {
        w: w + 2.0 * p,
        h,
        level: 0,
        penalty: 0.0,
        text: Some(text),
        parts: vec![],
        shape: LabelShape::Rect,
        ink: outline,
        inner,
        steps: vec![],
        scale,
    }
}

/// The size of the block of `lines`, which reaches `top` above its first and `bottom` below
/// its last baseline (spec §5.2), and its layout in a box with padding `p`. The soft hyphens
/// that lines break at do not show, and are left out (spec §5.3).
fn text_block(
    m: &Measurer,
    spec: &TextSpec,
    scale: f64,
    mut lines: Vec<String>,
    (top, bottom): (f64, f64),
    p: f64,
) -> (f64, f64, TextLayout) {
    lines
        .iter_mut()
        .for_each(|l| l.retain(|c| c != la_text::SOFT_HYPHEN));
    let size = spec.font.size * scale;
    let pitch = spec.font.line_height * size;
    let widths: Vec<f64> = lines
        .iter()
        .map(|l| m.width(&spec.font, scale, l))
        .collect();
    let mut wmax = 0.0;
    for &w in &widths {
        wmax = maxf(wmax, w);
    }
    let n = lines.len().max(1);
    let text = TextLayout {
        baselines: (0..n).map(|i| p + top + i as f64 * pitch).collect(),
        x_offset: p,
        x_offsets: line_offsets(&widths, wmax, p, spec.align),
        lines,
        widths,
        align: spec.align,
        font_size: size,
        scale,
        used: "original".into(),
        truncated: false,
    };
    (wmax, top + bottom + (n as f64 - 1.0) * pitch, text)
}

/// [`text_block`] of a text whose size the host gives, `None` for any other.
fn host_block(spec: &TextSpec, scale: f64, p: f64) -> Option<(f64, f64, TextLayout)> {
    let (w, h, lines) = spec.explicit.as_ref()?;
    let n = lines.len().max(1);
    let line_h = h * scale / n as f64;
    let text = TextLayout {
        lines: lines.clone(),
        widths: vec![w * scale; n],
        baselines: (0..n).map(|i| p + line_h * (i as f64 + 0.8)).collect(),
        x_offset: p,
        // host-measured lines all have the block's width
        x_offsets: vec![p; n],
        align: spec.align,
        font_size: spec.font.size * scale,
        scale,
        used: "original".into(),
        truncated: false,
    };
    Some((w * scale, h * scale, text))
}

/// Where lines of `widths` start in a box with padding `p`: aligned per `align` within the
/// widest line, `wmax` (spec §5.1).
fn line_offsets(widths: &[f64], wmax: f64, p: f64, align: TextAlign) -> Vec<f64> {
    let f = align.factor();
    widths.iter().map(|&w| p + (wmax - w) * f).collect()
}

/// `max_lines` of a text with wrap settings (spec §5.3): without one, a text that is
/// truncated at a width has one line, any other as many as it needs (`None`).
fn max_lines(w: &WrapSpec) -> Option<usize> {
    w.max_lines
        .or((w.max_width.is_some() && w.truncate != Truncate::None).then_some(1))
}

fn to_wrap_opts(spec: &TextSpec, scale: f64) -> Option<WrapOptions> {
    spec.wrap.as_ref().map(|w| WrapOptions {
        max_width: w.max_width.map(|x| x * scale),
        max_lines: max_lines(w).unwrap_or(usize::MAX),
        balance: w.balance,
        truncate: match w.truncate {
            Truncate::None => la_text::Truncate::None,
            Truncate::End => la_text::Truncate::End,
            Truncate::Middle => la_text::Truncate::Middle,
        },
    })
}

/// The normal wrap variants of a text with wrap settings (spec §5.3).
fn wrap_variants(
    spec: &TextSpec,
    text: &str,
    opts: &WrapOptions,
    measure: la_text::Measure,
) -> Vec<la_text::TextVariant> {
    let mut out = la_text::wrap_variants(text, opts, measure);
    if spec.wrap.as_ref().is_some_and(|w| max_lines(w).is_none()) {
        out.truncate(1); // no more lines than the width needs
    }
    out
}

/// The lines of a text broken by line feeds (hard breaks, spec §5.3; a `\r` before a
/// line feed is dropped), or `None` when it has none.
fn hard_lines(text: &str) -> Option<Vec<String>> {
    if !text.contains('\n') {
        return None;
    }
    Some(
        text.split('\n')
            .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
            .collect(),
    )
}

/// Narrowest line of a text that need not be broken into so many lines, in em of the
/// label's font: `France / 3` strands the 3 (spec §5.3).
const MIN_WRAP_LINE_EM: f64 = 1.5;

/// Whether breaking `text` into `lines` of these `widths` strands a few letters: a line is
/// too narrow, and not a first word that white space ends (`La / Paz`; not `Up / Set`).
fn stranded(spec: &TextSpec, scale: f64, text: &str, lines: &[String], widths: &[f64]) -> bool {
    let min_line = MIN_WRAP_LINE_EM * spec.font.size * scale;
    // (no white space: the second line follows the first one in the text, or a hyphen does)
    let word = || match lines {
        [a, b, ..] => text
            .replace(la_text::SOFT_HYPHEN, "")
            .split_once(a.as_str())
            .is_some_and(|(_, rest)| !rest.starts_with(b.as_str())),
        _ => false,
    };
    widths
        .iter()
        .enumerate()
        .any(|(k, &w)| w < min_line && !(k == 0 && word()))
}

/// Normal-level variants of one text (original or alternative).
fn text_variants(
    m: &Measurer,
    spec: &TextSpec,
    text: &str,
    pad: f64,
    scale: f64,
    used: &str,
) -> Vec<Variant> {
    let p = pad * scale;
    if let Some((w, h, mut text)) = host_block(spec, scale, p) {
        text.used = used.to_string();
        return vec![Variant {
            w: w + 2.0 * p,
            h: h + 2.0 * p,
            level: 0,
            penalty: 0.0,
            text: Some(text),
            parts: vec![],
            shape: LabelShape::Rect,
            ink: None,
            inner: Inner::of_box(h + 2.0 * p),
            steps: vec![],
            scale,
        }];
    }
    if let Some(lines) = hard_lines(text) {
        // the author's lines: never wrapped or truncated
        return vec![text_variant(m, spec, pad, scale, lines, used, false)];
    }
    let measure = |s: &str| m.width(&spec.font, scale, s);
    match to_wrap_opts(spec, scale) {
        None => vec![text_variant(
            m,
            spec,
            pad,
            scale,
            vec![text.to_string()],
            used,
            false,
        )],
        Some(opts) => wrap_variants(
            spec,
            text,
            &opts,
            m.wrap_measure(&spec.font, scale, text, &measure),
        )
        .into_iter()
        .enumerate()
        .filter(|(k, tv)| *k == 0 || !stranded(spec, scale, text, &tv.lines, &tv.widths))
        .map(|(_, tv)| {
            let u = if tv.truncated { "truncated" } else { used };
            let mut v = text_variant(m, spec, pad, scale, tv.lines, u, tv.truncated);
            v.penalty += 0.25 * (v.lines() as f64 - 1.0) + if tv.truncated { 1.0 } else { 0.0 };
            if v.lines() > 1 {
                v.steps.push("wrap".into());
            }
            if tv.truncated {
                v.steps.push("truncate".into());
            }
            v
        })
        .collect(),
    }
}

/// The most lines the `wrap` ladder step gives a text without `max_lines` (spec §5.3).
const WRAP_LINES: usize = 3;

/// Variants for the `wrap` ladder step.
fn extra_wrap(
    m: &Measurer,
    spec: &TextSpec,
    text: &str,
    pad: f64,
    scale: f64,
    used: &str,
) -> Vec<Variant> {
    if spec.explicit.is_some() || text.contains('\n') {
        return vec![];
    }
    let width = |s: &str| m.width(&spec.font, scale, s);
    let measure = m.wrap_measure(&spec.font, scale, text, &width);
    let stranded = |lines: &[String], widths: &[f64]| stranded(spec, scale, text, lines, widths);
    let normal_max = match &spec.wrap {
        Some(w) => {
            // lines beyond the normal variants, up to max_lines (or as without settings)
            let opts = to_wrap_opts(spec, scale).unwrap();
            let normal = wrap_variants(spec, text, &opts, measure);
            let have = normal.iter().map(|v| v.lines.len()).max().unwrap_or(1);
            let mut out = Vec::new();
            for n in (have + 1)..=max_lines(w).unwrap_or(WRAP_LINES) {
                let lines = la_text::balanced_wrap(text, n, opts.max_width, measure);
                if lines.len() > have
                    && !out
                        .iter()
                        .any(|v: &Variant| v.text.as_ref().map(|t| &t.lines) == Some(&lines))
                {
                    let mut v = text_variant(m, spec, pad, scale, lines, used, false);
                    if v.text
                        .as_ref()
                        .is_some_and(|t| stranded(&t.lines, &t.widths))
                    {
                        continue;
                    }
                    v.penalty += 0.25 * (v.lines() as f64 - 1.0);
                    v.steps.push("wrap".into());
                    out.push(v);
                }
            }
            return out;
        }
        None => WRAP_LINES,
    };
    la_text::extra_wrap_variants(text, normal_max, measure)
        .into_iter()
        .filter(|tv| !stranded(&tv.lines, &tv.widths))
        .map(|tv| {
            let mut v = text_variant(m, spec, pad, scale, tv.lines, used, tv.truncated);
            v.penalty += 0.25 * (v.lines() as f64 - 1.0);
            v.steps.push("wrap".into());
            v
        })
        .collect()
}

/// Truncated single-line variants for the `truncate` ladder step.
fn truncated(m: &Measurer, spec: &TextSpec, text: &str, pad: f64, scale: f64) -> Vec<Variant> {
    if spec.explicit.is_some() || text.contains('\n') {
        return vec![];
    }
    let measure = |s: &str| m.width(&spec.font, scale, s);
    let full = measure(text);
    let target = spec
        .wrap
        .as_ref()
        .and_then(|w| w.max_width)
        .map(|x| x * scale)
        .unwrap_or(full * 0.6);
    if target >= full {
        return vec![];
    }
    let wrap_measure = m.wrap_measure(&spec.font, scale, text, &measure);
    let mut out = Vec::new();
    for lines in [
        vec![la_text::truncate_end(text, target, wrap_measure)],
        la_text::truncate_middle(text, target, 1, wrap_measure),
    ] {
        if !out
            .iter()
            .any(|v: &Variant| v.text.as_ref().map(|t| &t.lines) == Some(&lines))
        {
            let mut v = text_variant(m, spec, pad, scale, lines, "truncated", true);
            v.penalty += 1.0;
            v.steps.push("truncate".into());
            out.push(v);
        }
    }
    out
}

fn fixed_variant(kind: FixedKind, w: f64, h: f64, shape: &LabelShape, p: f64) -> Variant {
    // The collision shape is relative to the padded box: a circle icon becomes the
    // circle inscribed in the box, a rounded box keeps its radius grown by the padding.
    let shape = match shape {
        LabelShape::Polygon(pts) => {
            LabelShape::Polygon(pts.iter().map(|q| *q + P::new(p, p)).collect())
        }
        LabelShape::Rounded(r) => LabelShape::Rounded(r + p),
        s => s.clone(),
    };
    Variant {
        w: w + 2.0 * p,
        h: h + 2.0 * p,
        level: 0,
        penalty: 0.0,
        text: None,
        parts: vec![PartLayout {
            kind: if kind == FixedKind::Icon {
                PartKind::Icon
            } else {
                PartKind::Box
            },
            rect: Rect::new(p, p, p + w, p + h),
            text: None,
        }],
        shape,
        ink: None,
        inner: Inner::of_box(h + 2.0 * p),
        steps: vec![],
        scale: 1.0,
    }
}

/// [`text_block`] of a composite's part, in the box of the part (spec §5.1).
fn part_block(m: &Measurer, spec: &TextSpec, scale: f64) -> (f64, f64, TextLayout) {
    host_block(spec, scale, 0.0).unwrap_or_else(|| {
        let (asc, desc, _) = m.vmetrics(&spec.font, scale);
        let lines = hard_lines(&spec.text).unwrap_or_else(|| vec![spec.text.clone()]);
        text_block(m, spec, scale, lines, (asc, desc), 0.0)
    })
}

fn composite_variant(
    m: &Measurer,
    row: bool,
    gap: f64,
    align: &str,
    parts: &[PartSpec],
    pad: f64,
    scale: f64,
) -> Variant {
    // measure parts
    let mut sizes = Vec::with_capacity(parts.len());
    for part in parts {
        sizes.push(match part {
            PartSpec::Text(t) => {
                let (w, h, text) = part_block(m, t, scale);
                (w, h, Some(text))
            }
            PartSpec::Fixed { w, h, .. } => (w * scale, h * scale, None),
        });
    }
    let gap = gap * scale;
    let p = pad * scale;
    let (mut main, mut cross) = (0.0, 0.0);
    for (i, (w, h, _)) in sizes.iter().enumerate() {
        let (a, b) = if row { (*w, *h) } else { (*h, *w) };
        main += a + if i > 0 { gap } else { 0.0 };
        cross = maxf(cross, b);
    }
    let mut out_parts = Vec::with_capacity(parts.len());
    let mut cursor = 0.0;
    for (i, ((w, h, mut text), spec)) in sizes.into_iter().zip(parts).enumerate() {
        if i > 0 {
            cursor += gap;
        }
        let (a, b) = if row { (w, h) } else { (h, w) };
        let off = match align {
            "start" => 0.0,
            "end" => cross - b,
            _ => (cross - b) * 0.5,
        };
        let (x, y) = if row {
            (p + cursor, p + off)
        } else {
            (p + off, p + cursor)
        };
        let rect = Rect::new(x, y, x + w, y + h);
        if let Some(t) = &mut text {
            t.x_offset += x;
            t.x_offsets.iter_mut().for_each(|dx| *dx += x);
            t.baselines.iter_mut().for_each(|dy| *dy += y);
        }
        let kind = match spec {
            PartSpec::Text(_) => PartKind::Text,
            PartSpec::Fixed {
                kind: FixedKind::Icon,
                ..
            } => PartKind::Icon,
            PartSpec::Fixed { .. } => PartKind::Box,
        };
        out_parts.push(PartLayout { kind, rect, text });
        cursor += a;
    }
    let (w, h) = if row { (main, cross) } else { (cross, main) };
    Variant {
        w: w + 2.0 * p,
        h: h + 2.0 * p,
        level: 0,
        penalty: 0.0,
        text: None,
        parts: out_parts,
        shape: LabelShape::Rect,
        ink: None,
        inner: Inner::of_box(h + 2.0 * p),
        steps: vec![],
        scale,
    }
}

/// The variants of the text label's alternative `k`.
fn alternative_variants(m: &Measurer, spec: &TextSpec, k: usize, pad: f64) -> Vec<Variant> {
    let used = format!("alternative:{k}");
    let mut out = text_variants(m, spec, &spec.alternatives[k], pad, 1.0, &used);
    for a in &mut out {
        a.penalty += 0.5 * (k as f64 + 1.0);
        a.steps.insert(0, "alternatives".into());
    }
    out
}

/// Normal (level-0) variants of an item. A text that would be truncated gives way to its
/// first alternative that is not (spec §5.3).
pub fn base_variants(m: &Measurer, item: &Item) -> Vec<Variant> {
    let pad = item.len.padding;
    match &item.label {
        LabelSpec::Text(spec) => {
            let truncated = |vs: &[Variant]| {
                vs.iter()
                    .any(|v| v.text.as_ref().is_some_and(|t| t.truncated))
            };
            let own = text_variants(m, spec, &spec.text, pad, 1.0, "original");
            if !truncated(&own) {
                return own;
            }
            (0..spec.alternatives.len())
                .map(|k| alternative_variants(m, spec, k, pad))
                .find(|vs| !truncated(vs))
                .unwrap_or(own)
        }
        LabelSpec::Fixed { kind, w, h, shape } => {
            vec![fixed_variant(*kind, *w, *h, shape, pad)]
        }
        LabelSpec::Composite {
            row,
            gap,
            align,
            parts,
        } => vec![composite_variant(
            m,
            *row,
            gap.px(item.em()),
            align,
            parts,
            pad,
            1.0,
        )],
    }
}

/// Variants added by one ladder step, given the variants that exist so far.
pub fn ladder_variants(
    m: &Measurer,
    item: &Item,
    step: &crate::model::opts::Step,
    existing: &[Variant],
    options: &crate::model::opts::DegradeOpts,
) -> Vec<Variant> {
    use crate::model::opts::Step;
    let pad = item.len.padding;
    let dedup = |out: Vec<Variant>| -> Vec<Variant> {
        let mut res: Vec<Variant> = Vec::new();
        for v in out {
            let dup = existing
                .iter()
                .chain(res.iter())
                .any(|e| e.text.is_some() && e.text == v.text && e.w == v.w && e.h == v.h);
            if !dup {
                res.push(v);
            }
        }
        res
    };
    match (step, &item.label) {
        (Step::Alternatives, LabelSpec::Text(spec)) => {
            let all = 0..spec.alternatives.len();
            dedup(
                all.flat_map(|k| alternative_variants(m, spec, k, pad))
                    .collect(),
            )
        }
        (Step::Wrap, LabelSpec::Text(spec)) => {
            let mut out = extra_wrap(m, spec, &spec.text, pad, 1.0, "original");
            for (k, alt) in spec.alternatives.iter().enumerate() {
                if existing.iter().any(|e| {
                    e.text
                        .as_ref()
                        .map(|t| t.used == format!("alternative:{k}"))
                        .unwrap_or(false)
                }) {
                    for mut a in extra_wrap(m, spec, alt, pad, 1.0, &format!("alternative:{k}")) {
                        a.penalty += 0.5 * (k as f64 + 1.0);
                        a.steps.insert(0, "alternatives".into());
                        out.push(a);
                    }
                }
            }
            dedup(out)
        }
        (Step::Truncate, LabelSpec::Text(spec)) => dedup(truncated(m, spec, &spec.text, pad, 1.0)),
        (Step::Shrink(f), _) => {
            // (a label without a text keeps its size)
            let Some(size) = smallest_font(&item.label) else {
                return vec![];
            };
            // no text below min_font_size: em of its size before a smaller font class, or px
            // (spec §9.4)
            let min_scale = match options.min_font_size {
                Length::Em(m) => m / item.class_scale.min(1.0),
                Length::Px(px) => px / size,
            };
            let mut out = Vec::new();
            let mut shrink = |s: f64| {
                for e in existing.iter().filter(|e| e.scale == 1.0) {
                    if let Some(mut v) = rescale(m, item, e, s) {
                        v.penalty = e.penalty + 2.0 * (1.0 - s);
                        v.steps = e.steps.clone();
                        v.steps.push(format!("shrink:{}", trim_float(s)));
                        out.push(v);
                    }
                }
            };
            let (mut s, mut last) = (*f, 1.0);
            let mut k = 0;
            while s >= min_scale - 1e-12 && s < 1.0 && k < 8 {
                shrink(s);
                last = s;
                s *= f;
                k += 1;
            }
            // the smallest size itself, where the next factor would pass it
            if k < 8 && s < 1.0 && min_scale < last - 1e-12 {
                shrink(min_scale);
            }
            dedup(out)
        }
        _ => vec![],
    }
}

/// The texts of a label.
pub fn texts(label: &LabelSpec) -> Vec<&TextSpec> {
    match label {
        LabelSpec::Text(t) => vec![t],
        LabelSpec::Composite { parts, .. } => parts
            .iter()
            .filter_map(|p| match p {
                PartSpec::Text(t) => Some(t),
                _ => None,
            })
            .collect(),
        LabelSpec::Fixed { .. } => vec![],
    }
}

/// The smallest font size (px) in a label, `None` without text.
fn smallest_font(label: &LabelSpec) -> Option<f64> {
    texts(label).iter().map(|t| t.font.size).reduce(f64::min)
}

/// The warnings for font families the engine does not have, one for each, where the first
/// label in it gets it from (spec §5.2): the texts are measured with the bundled font, while
/// whatever draws them may have the family. None for texts whose size the host gives, nor
/// for a family when the host measures the first text in it. `problem`: the problem of the
/// items, for the pointers.
pub fn unknown_fonts(m: &Measurer, problem: &serde_json::Value, items: &[Item]) -> Vec<Issue> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in items {
        for t in texts(&item.label) {
            let family = t.font.family.as_str();
            if t.explicit.is_some()
                || m.fonts.has(family)
                || !seen.insert(family)
                || m.by_host(&t.font, &t.text)
            {
                continue;
            }
            out.push(Issue::new(
                font_ptr(
                    &problem["items"][item.input],
                    item.input,
                    "family",
                    family,
                ),
                "unknown_font",
                format!("the engine has no font '{family}': its texts are measured with the bundled Noto Sans, and the label boxes may be too narrow or too wide; set font.file, pass a measure callback, or give the texts a width and height"),
            ));
        }
    }
    out
}

/// Most characters the message of `missing_glyphs` lists.
const MAX_LISTED_CHARS: usize = 12;

/// The warning for labels with characters their font has no glyph for, unless the host
/// measures them or gives the text's size (spec §5.2): such characters are measured with
/// the width of the font's empty glyph, and whatever draws them takes another font.
pub fn missing_glyphs(m: &Measurer, items: &[Item]) -> Option<Issue> {
    let mut chars: Vec<char> = Vec::new();
    let mut labels: Vec<usize> = Vec::new();
    for item in items {
        let mut found = false;
        for t in texts(&item.label) {
            if t.explicit.is_some() {
                continue;
            }
            let font = m.font(&t.font);
            for text in std::iter::once(&t.text).chain(&t.alternatives) {
                let missing = |c: &char| !la_text::is_invisible(*c) && !font.has_glyph(*c);
                if !text.chars().any(|c| missing(&c)) || m.by_host(&t.font, text) {
                    continue;
                }
                found = true;
                for c in text.chars().filter(missing) {
                    if !chars.contains(&c) {
                        chars.push(c);
                    }
                }
            }
        }
        if found {
            labels.push(item.input);
        }
    }
    let first = labels.first()?;
    let mut list: String = chars.iter().take(MAX_LISTED_CHARS).collect();
    if chars.len() > MAX_LISTED_CHARS {
        list.push('…');
    }
    Some(Issue::new(
        format!("/items/{first}/label"),
        "missing_glyphs",
        format!(
            "the font has no glyph for {list} ({} label{}): the label boxes may be too narrow or too wide; set font.file to a font with these characters, or measure the text in the host",
            labels.len(),
            if labels.len() == 1 { "" } else { "s" }
        ),
    ))
}

fn trim_float(x: f64) -> String {
    let s = format!("{:.4}", x);
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The same variant at another font scale.
fn rescale(m: &Measurer, item: &Item, v: &Variant, s: f64) -> Option<Variant> {
    let pad = item.len.padding;
    match &item.label {
        LabelSpec::Text(spec) => {
            let t = v.text.as_ref()?;
            if spec.explicit.is_some() {
                return text_variants(m, spec, &spec.text, pad, s, &t.used)
                    .into_iter()
                    .next();
            }
            Some(text_variant(
                m,
                spec,
                pad,
                s,
                t.lines.clone(),
                &t.used,
                t.truncated,
            ))
        }
        LabelSpec::Fixed { .. } => None,
        LabelSpec::Composite {
            row,
            gap,
            align,
            parts,
        } => Some(composite_variant(
            m,
            *row,
            gap.px(item.em()),
            align,
            parts,
            pad,
            s,
        )),
    }
}

/// Label area in em² of the first variant (priority term `label_size`).
pub fn label_size_em2(item: &Item, variants: &[Variant]) -> f64 {
    let em = item.em();
    variants
        .first()
        .map(|v| v.w * v.h / (em * em))
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::{BasicEnv, Env, FontSpec, TextMetrics};
    use serde_json::{json, Value};

    /// An environment that declares a host measurement callback.
    struct HostMeasure;

    impl Env for HostMeasure {}

    #[test]
    fn wrap_measure_uses_the_font_for_simple_shaping_without_host_measurement() {
        let font = FontSel {
            family: "default".into(),
            weight: 400,
            italic: false,
            size: 12.0,
            line_height: 1.2,
            file: None,
        };
        let width = |_: &str| 0.0;
        let prepared = |env: &dyn Env, shaping: &str, text: &str| {
            let m = Measurer::new(crate::fonts::bundled_fonts(), env, shaping);
            match m.wrap_measure(&font, 1.5, text, &width) {
                la_text::Measure::Font { size, .. } => {
                    assert_eq!(size, 18.0);
                    true
                }
                la_text::Measure::Callback(_) => false,
            }
        };
        let hebrew = "\u{5e9}\u{5dc}\u{5d5}\u{5dd}";
        assert!(prepared(&BasicEnv, "auto", "org.example.Foo"));
        assert!(prepared(&BasicEnv, "simple", "org.example.Foo"));
        assert!(prepared(&BasicEnv, "simple", hebrew));
        assert!(!prepared(&BasicEnv, "auto", hebrew));
        assert!(!prepared(&BasicEnv, "full", "org.example.Foo"));
        assert!(!prepared(&HostMeasure, "simple", "org.example.Foo"));
    }

    /// The placement of a composite label with these parts, in a font of 10 px.
    fn composite(parts: Value) -> Value {
        let problem = json!({
            "canvas": {"width": 400, "height": 200},
            "defaults": {"font": {"size": 10}, "padding": 2},
            "items": [{"anchor": {"type": "point", "x": 200, "y": 100},
                "label": {"type": "composite", "gap": 3, "parts": parts}}]
        });
        crate::place(&problem, &BasicEnv).unwrap()["placements"][0].take()
    }

    fn assert_near(v: &Value, expected: &[f64]) {
        let v: Vec<f64> = serde_json::from_value(v.clone()).unwrap();
        let near = v.iter().zip(expected).all(|(a, b)| (a - b).abs() < 1e-9);
        assert!(v.len() == expected.len() && near, "{v:?} != {expected:?}");
    }

    #[test]
    fn a_part_has_the_size_the_host_gives() {
        let p = composite(json!([
            {"type": "icon", "width": 12, "height": 12},
            {"type": "text", "text": "OrderService", "width": 110, "height": 36, "lines": ["Order", "Service"]}
        ]));
        assert_near(&json!([p["box"]["w"], p["box"]["h"]]), &[129.0, 40.0]);
        let part = &p["parts"][1];
        assert_near(&json!([part["box"]["w"], part["box"]["h"]]), &[110.0, 36.0]);
        assert_eq!(part["text"]["lines"], json!(["Order", "Service"]));
        assert_near(&part["text"]["baseline_offsets"], &[14.4, 32.4]);
        assert_near(&part["text"]["x_offsets"], &[0.0, 0.0]);
    }

    #[test]
    fn a_part_reports_its_own_font() {
        let p = composite(json!([
            {"type": "text", "text": "Coesfeld"},
            {"type": "icon", "width": 5, "height": 5},
            {"type": "text", "text": "4.9 %", "font": {"family": "Noto Sans", "weight": 700, "size": 14}}
        ]));
        let font = |part: usize| {
            let t = &p["parts"][part]["text"];
            json!([t["font_family"], t["font_weight"], t["font_size"]])
        };
        assert_eq!(font(0), json!(["default", 400, 10.0]));
        assert_eq!(font(2), json!(["Noto Sans", 700, 14.0]));
    }

    #[test]
    fn a_font_the_engine_does_not_have_warns_once() {
        /// A host that measures what is written in Inter.
        struct Inter;
        impl Env for Inter {
            fn measure(&self, text: &str, font: &FontSpec) -> Option<TextMetrics> {
                assert!(["", "Ab", "c"].contains(&text), "asked for {text:?}");
                (font.family == "Inter").then_some(TextMetrics {
                    width: text.len() as f64,
                    ascent: 8.0,
                    descent: 2.0,
                })
            }
        }
        let warnings = |defaults: &str, labels: Value, env: &dyn Env| -> Vec<String> {
            let items: Vec<Value> = (labels.as_array().unwrap().iter().enumerate())
                .map(|(i, l)| json!({"anchor": {"type": "point", "x": 40 + 60 * i, "y": 50}, "label": l}))
                .collect();
            let problem = json!({
                "canvas": {"width": 400, "height": 100},
                "defaults": {"font": {"family": defaults}},
                "items": items
            });
            let result = crate::place(&problem, env).unwrap();
            let warnings = result.get("warnings").and_then(|w| w.as_array());
            (warnings.into_iter().flatten())
                .map(|w| {
                    assert_eq!(w["code"], "unknown_font");
                    w["pointer"].as_str().unwrap().to_owned()
                })
                .collect()
        };
        let text = |family: &str| json!({"type": "text", "text": "Ab", "font": {"family": family}});
        let plain = json!({"type": "text", "text": "Ab\r\nc"});
        // the bundled font by its names, and lists that accept it
        for family in ["default", "noto sans", "sans-serif", "Inter, sans-serif"] {
            assert_eq!(warnings(family, json!([plain]), &BasicEnv), [""; 0]);
        }
        let labels = json!([
            plain,
            text("Arial"),
            plain,
            {"type": "composite", "parts": [{"type": "icon", "width": 9, "height": 9}, text("Georgia, serif")]},
            {"type": "text", "text": "Ab", "width": 20, "height": 10, "font": {"family": "Lato"}}
        ]);
        let others = [
            "/items/1/label/font/family",
            "/items/3/label/parts/1/font/family",
        ];
        let all = [&["/defaults/font/family"][..], &others].concat();
        assert_eq!(warnings("Inter", labels.clone(), &BasicEnv), all);
        assert_eq!(warnings("Inter", labels, &Inter), others);
    }

    #[test]
    fn a_line_feed_breaks_the_line_of_a_part() {
        let p = composite(json!([{"type": "text", "text": "Paris\r\nii", "align": "end"}]));
        let part = &p["parts"][0];
        assert_eq!(part["text"]["lines"], json!(["Paris", "ii"]));
        // ascent and descent of the bundled font, and the default line pitch of 1.2
        let w: Vec<f64> = serde_json::from_value(part["text"]["line_widths"].clone()).unwrap();
        assert_near(&json!([part["box"]["w"], part["box"]["h"]]), &[w[0], 25.62]);
        assert_near(&part["text"]["baseline_offsets"], &[10.69, 22.69]);
        assert_near(&part["text"]["x_offsets"], &[0.0, w[0] - w[1]]);
    }
}
