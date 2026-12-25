//! Wrapping, balancing and truncation of text labels (spec §5.3).
//!
//! Every function takes a [`Measure`]: simple shaping with a font at a size
//! ([`Measure::Font`]), or a closure that returns the width of a string (a host
//! measurement, full shaping, …; `&closure` converts into [`Measure::Callback`]), so the
//! algorithms work with any font and size. With [`Measure::Font`] a text is prepared once
//! ([`MeasuredText`]) and every candidate line is measured in constant time, with results
//! bit-identical to the callback `|s| font.width(s, size)`; a callback is called once per
//! distinct line. Positions are code point indices. A line `[s..=e]` is the text from code
//! point `s` to `e` without trailing white space and without soft hyphens, but with a hyphen
//! if it ends at the break after a soft hyphen; the next line starts after `e`, skipping
//! white space and soft hyphens. Blank texts produce a single empty line.
//!
//! Searches assume that extending a line never makes it narrower, but for the hyphen it may
//! end in. They start where a line of average characters would end and move away from there
//! in doubling steps, so wrapping measures a few lines of about the right length, however
//! long the text is.

use std::borrow::Cow;
use std::collections::HashMap;

use crate::breaks::breaks_of;
use crate::unicode::{is_mark, is_trimmed, SOFT_HYPHEN};
use crate::{Font, MeasuredText};

const ELLIPSIS: char = '\u{2026}';

/// How the wrapping functions measure text.
///
/// `&closure` converts into [`Measure::Callback`], so both
/// `greedy_wrap(text, w, &|s: &str| font.width_shaped(s, 12.0))` and
/// `greedy_wrap(text, w, Measure::Font { font, size: 12.0 })` work.
#[derive(Clone, Copy)]
pub enum Measure<'a> {
    /// Simple shaping, [`Font::width`]: each text is prepared once ([`MeasuredText`]) and
    /// every candidate line is measured in constant time, with the same results as the
    /// callback `|s| font.width(s, size)`.
    Font {
        /// The font.
        font: &'a Font,
        /// The font size in px.
        size: f64,
    },
    /// Any width function (a host measurement, full shaping, …), called once per distinct
    /// candidate line.
    Callback(&'a dyn Fn(&str) -> f64),
}

impl Measure<'_> {
    /// The width of `text`.
    pub fn width(&self, text: &str) -> f64 {
        match *self {
            Measure::Font { font, size } => font.width(text, size),
            Measure::Callback(measure) => measure(text),
        }
    }
}

impl<'a, F: Fn(&str) -> f64> From<&'a F> for Measure<'a> {
    fn from(measure: &'a F) -> Self {
        Measure::Callback(measure)
    }
}

impl std::fmt::Debug for Measure<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Measure::Font { font, size } => f
                .debug_struct("Font")
                .field("font", font)
                .field("size", size)
                .finish(),
            Measure::Callback(_) => f.write_str("Callback(..)"),
        }
    }
}

/// How text that does not fit in `max_lines` lines of `max_width` is shortened.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Truncate {
    /// Keep the greedy lines even if there are more than `max_lines` of them.
    #[default]
    None,
    /// Shorten the last line with `…`.
    End,
    /// Replace the middle of the text with `…`.
    Middle,
}

/// Wrap settings of a text label (`wrap` and `truncate` of the problem).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WrapOptions {
    /// Maximum line width; `None` wraps only when `max_lines > 1` asks for it.
    pub max_width: Option<f64>,
    /// Maximum number of lines (values below 1 count as 1).
    pub max_lines: usize,
    /// Offer balanced variants (otherwise only the greedy wrap).
    pub balance: bool,
    /// What happens when the text needs more than `max_lines` lines.
    pub truncate: Truncate,
}

impl Default for WrapOptions {
    /// No width limit, unlimited lines, balanced, no truncation.
    fn default() -> Self {
        WrapOptions {
            max_width: None,
            max_lines: usize::MAX,
            balance: true,
            truncate: Truncate::None,
        }
    }
}

/// One way of laying out a text label.
#[derive(Clone, Debug, PartialEq)]
pub struct TextVariant {
    /// The lines, top to bottom.
    pub lines: Vec<String>,
    /// `measure(line)` of every line.
    pub widths: Vec<f64>,
    /// Whether text was replaced by `…`.
    pub truncated: bool,
}

/// A line as `(first, last)` code point indices (before trimming).
type Span = (usize, usize);

/// A text prepared for wrapping: code points, break opportunities and line widths.
struct Wrapper<'a> {
    text: &'a str,
    chars: Vec<char>,
    /// Byte offset of every code point, plus `text.len()`.
    bytes: Vec<usize>,
    breaks: Vec<usize>,
    measure: Measure<'a>,
    /// The text prepared at a size, for [`Measure::Font`].
    prepared: Option<(MeasuredText, f64)>,
    /// The widths of lines that the prepared text does not have.
    widths: HashMap<Span, f64>,
    /// The mean width of a code point.
    mean: f64,
}

impl<'a> Wrapper<'a> {
    fn new(text: &'a str, measure: Measure<'a>) -> Self {
        let (mut bytes, chars): (Vec<usize>, Vec<char>) = text.char_indices().unzip();
        bytes.push(text.len());
        let breaks = breaks_of(&chars);
        let prepared = match measure {
            Measure::Font { font, size } => Some((MeasuredText::new(font, text), size)),
            Measure::Callback(_) => None,
        };
        let mut wrapper = Wrapper {
            text,
            chars,
            bytes,
            breaks,
            measure,
            prepared,
            widths: HashMap::new(),
            mean: 0.0,
        };
        if let [line] = wrapper.single_line()[..] {
            wrapper.mean = wrapper.width(line) / wrapper.len() as f64;
        }
        wrapper
    }

    fn len(&self) -> usize {
        self.chars.len()
    }

    /// The first code point at or after `i` that a line can start with.
    fn skip_spaces(&self, mut i: usize) -> usize {
        while i < self.len() && is_trimmed(self.chars[i]) {
            i += 1;
        }
        i
    }

    /// The end (exclusive) of line `[s..=e]` without trailing white space and soft hyphens.
    fn line_end(&self, (s, e): Span) -> usize {
        let mut end = e + 1;
        while end > s && is_trimmed(self.chars[end - 1]) {
            end -= 1;
        }
        end
    }

    /// Whether a line that ends after code point `e` shows a hyphen.
    fn hyphenated(&self, e: usize) -> bool {
        self.chars[e] == SOFT_HYPHEN && self.breaks.binary_search(&e).is_ok()
    }

    /// The text of line `[s..=e]`.
    fn line(&self, span: Span) -> Cow<'a, str> {
        let text = &self.text[self.bytes[span.0]..self.bytes[self.line_end(span)]];
        if self.hyphenated(span.1) {
            return Cow::Owned(without_soft_hyphens(text).into_owned() + "-");
        }
        without_soft_hyphens(text)
    }

    /// The width of line `[s..=e]`.
    fn width(&mut self, span: Span) -> f64 {
        match &self.prepared {
            Some((text, size)) if !self.hyphenated(span.1) => {
                return text.width(span.0, self.line_end(span), *size);
            }
            _ => {}
        }
        if let Some(&width) = self.widths.get(&span) {
            return width;
        }
        let width = self.measure.width(&self.line(span));
        self.widths.insert(span, width);
        width
    }

    /// The width of line `[s..=e]` without a hyphen that it ends in.
    fn bare_width(&mut self, (s, e): Span) -> f64 {
        self.width((s, if self.hyphenated(e) { e - 1 } else { e }))
    }

    /// The index of the first break opportunity at or after `k`.
    fn first_break(&self, k: usize) -> usize {
        self.breaks.partition_point(|&b| b < k)
    }

    /// Where a line may end: at break opportunity `i`, or (after the last one) with the text.
    fn end(&self, i: usize) -> usize {
        self.breaks.get(i).copied().unwrap_or(self.len() - 1)
    }

    /// Where a line of width `w` from `s` would end if all code points were equally wide.
    fn guess(&self, s: usize, w: f64) -> usize {
        s.saturating_add((w / self.mean) as usize)
    }

    /// Whether the line `[s..=e]` is at most `w` wide, not counting a hyphen it ends in. Of a
    /// line far longer than that, only a part about twice as wide is measured.
    fn line_fits(&mut self, (s, e): Span, w: f64) -> bool {
        let part = self.guess(s, 2.0 * w);
        (part >= e || self.bare_width((s, part)) <= w) && self.bare_width((s, e)) <= w
    }

    /// Of the ends from `first` on (see [`Wrapper::end`]) of a line from `s`: one after the
    /// last at which it is at most `w` wide (`first` if none is), and the first at which it
    /// is wider even without a hyphen (one after the last end if the rest of the text fits).
    fn last_fitting(&mut self, s: usize, first: usize, w: f64) -> (usize, usize) {
        let guess = self.first_break(self.guess(s, w));
        let too_wide = first_unfit(first, self.breaks.len() + 1, guess, |i| {
            self.line_fits((s, self.end(i)), w)
        });
        let mut i = too_wide;
        while i > first && self.hyphenated(self.end(i - 1)) && self.width((s, self.end(i - 1))) > w
        {
            i -= 1;
        }
        (i, too_wide)
    }

    /// Greedy wrap at width `w`: every line ends at the last end that fits, else at an
    /// emergency break. Stops after `limit` lines.
    fn greedy(&mut self, w: f64, limit: usize) -> Vec<Span> {
        let mut lines = Vec::new();
        let mut s = self.skip_spaces(0);
        while s < self.len() && lines.len() < limit {
            let first = self.first_break(s);
            let (i, _) = self.last_fitting(s, first, w);
            let e = if i > first {
                self.end(i - 1)
            } else {
                self.emergency(s, w)
            };
            lines.push((s, e));
            s = self.skip_spaces(e + 1);
        }
        lines
    }

    /// Whether a line may end after code point `e` without splitting off combining marks.
    fn can_end(&self, e: usize) -> bool {
        e + 1 >= self.len() || !is_mark(self.chars[e + 1])
    }

    /// Emergency break inside the segment starting at `s` (no break opportunity fits): the
    /// last end before the segment's end that fits, else the shortest line.
    fn emergency(&mut self, s: usize, w: f64) -> usize {
        let segment_end = self.end(self.first_break(s));
        let guess = self.guess(s, w);
        let unfit = first_unfit(s, segment_end, guess, |e| self.width((s, e)) <= w);
        (s..unfit)
            .rev()
            .chain(unfit..segment_end)
            .find(|&e| self.can_end(e))
            .unwrap_or(segment_end)
    }

    /// Whether every line ends at a break opportunity or at the end of the text (none at
    /// an emergency break).
    fn at_breaks(&self, lines: &[Span]) -> bool {
        lines
            .iter()
            .all(|&(_, e)| e + 1 >= self.len() || self.breaks.binary_search(&e).is_ok())
    }

    /// Whether `greedy(w)` needs at most `n` lines.
    fn fits(&mut self, w: f64, n: usize) -> bool {
        let lines = self.greedy(w, n - 1);
        let s = self.skip_spaces(lines.last().map_or(0, |&(_, e)| e + 1));
        // the rest is one more line if it fits, or if no line is shorter
        s >= self.len()
            || self.line_fits((s, self.len() - 1), w)
            || !(s..self.len() - 1).any(|e| self.can_end(e))
    }

    /// The greedy wrap at width `w` and the width of its widest line, if it has at most `n`
    /// lines and no emergency break; else the least width above `w` at which that can change.
    fn within(&mut self, w: f64, n: usize) -> Result<(Vec<Span>, f64), f64> {
        let (mut lines, mut widest, mut next) = (Vec::new(), 0.0, f64::INFINITY);
        let mut s = self.skip_spaces(0);
        while s < self.len() {
            // the last line has to end with the text
            let first = if lines.len() + 1 < n {
                self.first_break(s)
            } else {
                self.breaks.len()
            };
            let (i, too_wide) = self.last_fitting(s, first, w);
            for end in i..=too_wide.min(self.breaks.len()) {
                let line = (s, self.end(end));
                let mut width = self.bare_width(line);
                if width <= w {
                    width = self.width(line);
                }
                if width > w && width < next {
                    next = width;
                }
            }
            if i == first {
                return Err(next);
            }
            let line = (s, self.end(i - 1));
            let width = self.width(line);
            if width > widest {
                widest = width;
            }
            lines.push(line);
            s = self.skip_spaces(line.1 + 1);
        }
        Ok((lines, widest))
    }

    /// Balanced wrap into at most `n` lines (spec §5.3): the greedy wrap at the smallest
    /// width that needs no more lines and no emergency break, at `max_width` if none does.
    fn balanced(&mut self, n: usize, max_width: Option<f64>) -> Vec<Span> {
        let n = n.max(1);
        let mut lines = match max_width {
            Some(m) => self.greedy(m, usize::MAX),
            None => self.single_line(),
        };
        if lines.len() > n || !self.at_breaks(&lines) {
            return lines;
        }
        let (mut widest, mut total) = (0.0, 0.0);
        for &line in &lines {
            let width = self.width(line);
            total += width;
            if width > widest {
                widest = width;
            }
        }
        // The smallest width lies in [lo, hi], and `lines` is the wrap at hi. Start a little
        // above lines of even width and move away from there in doubling steps, then halve
        // the interval.
        let (mut lo, mut hi) = (0.0, widest);
        let segment = total / (self.breaks.len() + 1) as f64;
        let mut step = 0.0625 * segment;
        let mut w = total / n as f64 + 0.5 * segment;
        if w >= hi {
            w = hi - step;
        }
        while lo < hi {
            let narrower = self.within(if lo <= w && w < hi { w } else { lo }, n);
            match narrower {
                Ok((_, widest)) => hi = widest,
                Err(next) => lo = next,
            }
            let half = 0.5 * (hi - lo);
            let reach = if step < half { step } else { half };
            step *= 2.0;
            w = lo + reach;
            if let Ok((narrower, _)) = narrower {
                lines = narrower;
                w = hi - reach;
            }
        }
        lines
    }

    /// The whole text as one line.
    fn single_line(&self) -> Vec<Span> {
        let first = self.skip_spaces(0);
        if first < self.len() {
            vec![(first, self.len() - 1)]
        } else {
            Vec::new()
        }
    }

    /// The lines as strings; a blank text is one empty line.
    fn strings(&self, lines: &[Span]) -> Vec<String> {
        if lines.is_empty() {
            return vec![String::new()];
        }
        self.texts(lines)
    }

    fn texts(&self, lines: &[Span]) -> Vec<String> {
        lines
            .iter()
            .map(|&span| self.line(span).into_owned())
            .collect()
    }

    fn variant(&self, lines: Vec<String>, truncated: bool) -> TextVariant {
        let widths = lines.iter().map(|line| self.measure.width(line)).collect();
        TextVariant {
            lines,
            widths,
            truncated,
        }
    }

    /// The variant of the lines `spans` (not truncated; `lines` are their strings).
    fn spans_variant(&mut self, spans: &[Span], lines: Vec<String>) -> TextVariant {
        if spans.is_empty() {
            return self.variant(lines, false);
        }
        let widths = spans.iter().map(|&span| self.width(span)).collect();
        TextVariant {
            lines,
            widths,
            truncated: false,
        }
    }
}

/// `text` without its soft hyphens.
fn without_soft_hyphens(text: &str) -> Cow<'_, str> {
    if text.contains(SOFT_HYPHEN) {
        Cow::Owned(text.replace(SOFT_HYPHEN, ""))
    } else {
        Cow::Borrowed(text)
    }
}

/// The first index of `lo..hi` that does not fit (`hi` if all do), when all before a fitting
/// one fit. Starts at `guess` and moves away from it in doubling steps, then halves what is
/// left: a good guess takes two calls.
fn first_unfit(
    mut lo: usize,
    mut hi: usize,
    guess: usize,
    mut fits: impl FnMut(usize) -> bool,
) -> usize {
    let (mut i, mut step) = (guess, 0);
    while lo < hi {
        i = i.clamp(lo, hi - 1);
        let fit = fits(i);
        if fit {
            lo = i + 1;
        } else {
            hi = i;
        }
        step = step.min(hi.saturating_sub(lo + 1) / 2);
        i = if fit {
            lo + step
        } else {
            hi.saturating_sub(step + 1)
        };
        step = 2 * step + 1;
    }
    lo
}

/// Greedy wrap: every line takes the rest of the text if it fits `max_width`, else extends
/// to the last break opportunity that fits; a segment wider than `max_width` is broken at
/// the last code point position that fits (never before a combining mark, at least one
/// code point).
pub fn greedy_wrap<'a>(text: &str, max_width: f64, measure: impl Into<Measure<'a>>) -> Vec<String> {
    let mut wrapper = Wrapper::new(text, measure.into());
    let lines = wrapper.greedy(max_width, usize::MAX);
    wrapper.strings(&lines)
}

/// Balanced wrap into at most `n_lines` lines: `greedy_wrap` at the smallest width (up to
/// `max_width`) that needs at most `n_lines` lines, all of which end at break opportunities.
/// If even `max_width` needs more lines or breaks a segment, the result is
/// `greedy_wrap(text, max_width)`.
pub fn balanced_wrap<'a>(
    text: &str,
    n_lines: usize,
    max_width: Option<f64>,
    measure: impl Into<Measure<'a>>,
) -> Vec<String> {
    let mut wrapper = Wrapper::new(text, measure.into());
    let lines = wrapper.balanced(n_lines, max_width);
    wrapper.strings(&lines)
}

/// Shortens `text` with a trailing `…` to fit `max_width`: the longest code point prefix
/// (not separated from its combining marks, trailing white space removed) such that
/// `prefix + "…"` fits; `"…"` if none does. A text that fits is returned unchanged, but for
/// its soft hyphens, which are left out.
pub fn truncate_end<'a>(text: &str, max_width: f64, measure: impl Into<Measure<'a>>) -> String {
    let measure = measure.into();
    let text = &*without_soft_hyphens(text);
    let full = measure.width(text);
    if full <= max_width {
        return text.to_owned();
    }
    let (mut bytes, chars): (Vec<usize>, Vec<char>) = text.char_indices().unzip();
    bytes.push(text.len());
    let shortened = |mut keep: usize| {
        while keep > 0 && is_trimmed(chars[keep - 1]) {
            keep -= 1;
        }
        format!("{}{ELLIPSIS}", &text[..bytes[keep]])
    };
    let guess = max_width / (full / chars.len() as f64);
    let unfit = first_unfit(1, chars.len(), guess as usize, |keep| {
        measure.width(&shortened(keep)) <= max_width
    });
    let keep = (1..unfit).rev().find(|&keep| !is_mark(chars[keep]));
    shortened(keep.unwrap_or(0))
}

/// Replaces the middle of `text` (trimmed) with `…` so that its greedy wrap at `max_width`
/// has at most `max_lines` lines, removing the fewest code points `r >= 1` (binary search):
/// the left part keeps `ceil((n - r) / 2)` code points, the right part `floor((n - r) / 2)`,
/// both shrunk so that no base is separated from its combining marks, with the white space
/// next to `…` removed. Returns the wrapped lines; a text that fits is only wrapped.
pub fn truncate_middle<'a>(
    text: &str,
    max_width: f64,
    max_lines: usize,
    measure: impl Into<Measure<'a>>,
) -> Vec<String> {
    let measure = measure.into();
    let max_lines = max_lines.max(1);
    let text = text.trim_matches(is_trimmed);
    let mut full = Wrapper::new(text, measure);
    if full.fits(max_width, max_lines) {
        let lines = full.greedy(max_width, usize::MAX);
        return full.strings(&lines);
    }
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let candidate = |removed: usize| -> String {
        let keep = n - removed;
        let mut left = keep.div_ceil(2);
        while left > 0 && is_mark(chars[left]) {
            left -= 1;
        }
        let mut right = n - keep / 2;
        while right < n && is_mark(chars[right]) {
            right += 1;
        }
        while left > 0 && is_trimmed(chars[left - 1]) {
            left -= 1;
        }
        while right < n && is_trimmed(chars[right]) {
            right += 1;
        }
        chars[..left]
            .iter()
            .chain([ELLIPSIS].iter())
            .chain(chars[right..].iter())
            .collect()
    };
    let (mut lo, mut hi) = (1, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if Wrapper::new(&candidate(mid), measure).fits(max_width, max_lines) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    greedy_wrap(&candidate(lo), max_width, measure)
}

/// The layout variants of a text label with wrap settings (spec §5.3 "Variants").
///
/// `L_min` is the line count of the greedy wrap at `max_width` (1 without `max_width`).
/// If `L_min <= max_lines`: the balanced wraps into `L_min ..= min(L_min + 2, max_lines)`
/// lines (only the greedy wrap if `balance` is false), without duplicates. Otherwise the
/// text is truncated: [`Truncate::End`] keeps the first `max_lines - 1` greedy lines and
/// [shortens](truncate_end) the rest of the text into the last line, [`Truncate::Middle`]
/// uses [`truncate_middle`], and [`Truncate::None`] keeps the whole text in the
/// [balanced](balanced_wrap) wrap into `max_lines` lines without a width limit (lines may
/// exceed `max_width`; `truncated == false`).
pub fn wrap_variants<'a>(
    text: &str,
    opts: &WrapOptions,
    measure: impl Into<Measure<'a>>,
) -> Vec<TextVariant> {
    let measure = measure.into();
    let mut wrapper = Wrapper::new(text, measure);
    let max_lines = opts.max_lines.max(1);
    let greedy = match opts.max_width {
        Some(m) => wrapper.greedy(m, max_lines.saturating_add(1)),
        None => wrapper.single_line(),
    };
    let l_min = greedy.len().max(1);
    if l_min <= max_lines {
        if !opts.balance {
            let lines = wrapper.strings(&greedy);
            return vec![wrapper.spans_variant(&greedy, lines)];
        }
        let mut variants: Vec<TextVariant> = Vec::new();
        for n in l_min..=(l_min.saturating_add(2)).min(max_lines) {
            let spans = wrapper.balanced(n, opts.max_width);
            let lines = wrapper.strings(&spans);
            if variants.iter().all(|v| v.lines != lines) {
                variants.push(wrapper.spans_variant(&spans, lines));
            }
        }
        return variants;
    }
    // `l_min > max_lines >= 1` implies a max_width
    let (Some(max_width), Truncate::End | Truncate::Middle) = (opts.max_width, opts.truncate)
    else {
        // keep the text, give up the width: the narrowest wrap into max_lines lines
        let spans = wrapper.balanced(max_lines, None);
        let lines = wrapper.strings(&spans);
        return vec![wrapper.spans_variant(&spans, lines)];
    };
    let lines = if opts.truncate == Truncate::End {
        let mut lines = wrapper.texts(&greedy[..max_lines - 1]);
        let (rest_start, _) = greedy[max_lines - 1];
        let rest = wrapper.line((rest_start, wrapper.len() - 1));
        lines.push(truncate_end(&rest, max_width, measure));
        lines
    } else {
        truncate_middle(text, max_width, max_lines, measure)
    };
    vec![wrapper.variant(lines, true)]
}

/// Extra variants for the `wrap` ladder step of labels without wrap settings: the balanced
/// wraps into `2 ..= max_lines` lines, without duplicates, single-line results and results
/// with a line that ends inside a word (an emergency break: more lines than the break
/// opportunities allow).
pub fn extra_wrap_variants<'a>(
    text: &str,
    max_lines: usize,
    measure: impl Into<Measure<'a>>,
) -> Vec<TextVariant> {
    let mut wrapper = Wrapper::new(text, measure.into());
    let mut variants: Vec<TextVariant> = Vec::new();
    // No wrap has more lines than code points, so larger counts only repeat variants.
    for n in 2..=max_lines.min(wrapper.len()) {
        let spans = wrapper.balanced(n, None);
        if spans.len() < 2 || !wrapper.at_breaks(&spans) {
            continue;
        }
        let lines = wrapper.strings(&spans);
        if variants.iter().all(|v| v.lines != lines) {
            variants.push(wrapper.spans_variant(&spans, lines));
        }
    }
    variants
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every code point is 1 wide, spaces too.
    fn count(s: &str) -> f64 {
        s.chars().count() as f64
    }

    #[test]
    fn greedy_takes_the_largest_fitting_break() {
        assert_eq!(greedy_wrap("aaa bbb ccc", 7.0, &count), ["aaa bbb", "ccc"]);
        assert_eq!(
            greedy_wrap("aaa bbb ccc", 6.0, &count),
            ["aaa", "bbb", "ccc"]
        );
        assert_eq!(
            greedy_wrap("org.example.Foo", 12.0, &count),
            ["org.example.", "Foo"]
        );
        assert_eq!(
            greedy_wrap("  lead  trail  ", 100.0, &count),
            ["lead  trail"]
        );
        assert_eq!(greedy_wrap("", 10.0, &count), [""]);
        assert_eq!(greedy_wrap("   ", 10.0, &count), [""]);
    }

    #[test]
    fn soft_hyphens_show_only_where_a_line_ends() {
        let text = "Donau\u{AD}dampf\u{AD}schiff";
        assert_eq!(greedy_wrap(text, 17.0, &count), ["Donaudampfschiff"]);
        assert_eq!(greedy_wrap(text, 11.0, &count), ["Donaudampf-", "schiff"]);
        assert_eq!(
            greedy_wrap(text, 10.0, &count),
            ["Donau-", "dampf-", "schiff"]
        );
        // a hyphen has to fit as well
        assert_eq!(
            greedy_wrap(text, 5.0, &count),
            ["Donau", "dampf", "schif", "f"]
        );
        assert_eq!(
            balanced_wrap(text, 2, None, &count),
            ["Donaudampf-", "schiff"]
        );
        assert_eq!(
            balanced_wrap("\u{AD}auf\u{AD} dem\u{AD}", 2, None, &count),
            ["auf", "dem"]
        );
        assert_eq!(truncate_end(text, 8.0, &count), "Donauda…");
        assert_eq!(truncate_middle(text, 8.0, 1, &count), ["Dona…iff"]);
    }

    /// A line can be narrower than a shorter one that ends in a hyphen.
    #[test]
    fn a_hyphen_wider_than_the_next_letters() {
        let wide = |s: &str| s.chars().map(|c| if c == '-' { 3.0 } else { 1.0 }).sum();
        let text = "ab\u{AD}c\u{AD}defg";
        assert_eq!(greedy_wrap("ab\u{AD}c", 3.0, &wide), ["abc"]);
        assert_eq!(greedy_wrap(text, 5.0, &wide), ["ab-", "cdefg"]);
        assert_eq!(greedy_wrap(text, 6.0, &wide), ["abc-", "defg"]);
        assert_eq!(balanced_wrap(text, 2, None, &wide), ["ab-", "cdefg"]);
        assert_eq!(balanced_wrap("ab\u{AD}c d", 2, None, &wide), ["abc", "d"]);
    }

    #[test]
    fn emergency_breaks() {
        assert_eq!(greedy_wrap("abcdefgh", 3.0, &count), ["abc", "def", "gh"]);
        assert_eq!(greedy_wrap("ab cdefgh", 3.0, &count), ["ab", "cde", "fgh"]);
        assert_eq!(greedy_wrap("abc", 0.0, &count), ["a", "b", "c"]);
        // never separate a base from its combining mark
        assert_eq!(
            greedy_wrap("ae\u{301}b", 2.0, &count),
            ["a", "e\u{301}", "b"]
        );
        assert_eq!(
            greedy_wrap("e\u{301}\u{302}x", 1.0, &count),
            ["e\u{301}\u{302}", "x"]
        );
    }

    #[test]
    fn balanced() {
        assert_eq!(
            balanced_wrap("aaa bbb ccc ddd", 2, None, &count),
            ["aaa bbb", "ccc ddd"]
        );
        assert_eq!(
            balanced_wrap("aaa bbb ccc ddd", 1, None, &count),
            ["aaa bbb ccc ddd"]
        );
        assert_eq!(
            balanced_wrap("aaaaaaaa b c", 2, None, &count),
            ["aaaaaaaa", "b c"]
        );
        assert_eq!(
            balanced_wrap("aaa bbb ccc ddd", 2, Some(5.0), &count),
            ["aaa", "bbb", "ccc", "ddd"]
        );
        assert_eq!(balanced_wrap("", 2, None, &count), [""]);
    }

    #[test]
    fn truncation() {
        assert_eq!(truncate_end("abcdef", 6.0, &count), "abcdef");
        assert_eq!(truncate_end("abcdef", 4.0, &count), "abc…");
        assert_eq!(truncate_end("ab cdef", 4.0, &count), "ab…");
        assert_eq!(truncate_end("abe\u{301}f", 4.0, &count), "ab…");
        assert_eq!(truncate_end("abc", 0.0, &count), "…");
        assert_eq!(
            truncate_middle("org.example.Foo", 7.0, 1, &count),
            ["org…Foo"]
        );
        assert_eq!(truncate_middle("abcdefgh", 5.0, 1, &count), ["ab…gh"]);
        assert_eq!(truncate_middle("abc defgh", 5.0, 1, &count), ["ab…gh"]);
        assert_eq!(truncate_middle("abc", 5.0, 1, &count), ["abc"]);
    }

    #[test]
    fn variants() {
        let opts = WrapOptions {
            max_width: Some(8.0),
            max_lines: 3,
            ..WrapOptions::default()
        };
        let v = wrap_variants("aa bb cc dd ee ff", &opts, &count);
        let lines: Vec<_> = v.iter().map(|v| v.lines.clone()).collect();
        assert_eq!(
            lines,
            [
                vec!["aa bb cc", "dd ee ff"],
                vec!["aa bb", "cc dd", "ee ff"]
            ]
        );
        assert_eq!(v[0].widths, [8.0, 8.0]);
        // balanced(3) equals balanced(2) here and is deduplicated
        let same = WrapOptions {
            max_width: Some(7.0),
            ..opts
        };
        assert_eq!(wrap_variants("aaa bbb ccc ddd", &same, &count).len(), 1);

        let greedy = WrapOptions {
            balance: false,
            ..opts
        };
        assert_eq!(
            wrap_variants("aa bb cc dd ee ff", &greedy, &count)[0].lines,
            ["aa bb cc", "dd ee ff"]
        );

        let end = WrapOptions {
            max_width: Some(7.0),
            max_lines: 1,
            truncate: Truncate::End,
            ..opts
        };
        let v = wrap_variants("aaa bbb ccc ddd", &end, &count);
        assert_eq!(
            (v[0].lines.clone(), v[0].truncated),
            (vec!["aaa bb…".to_owned()], true)
        );
        let v = wrap_variants(
            "aaa bbb ccc ddd",
            &WrapOptions {
                max_lines: 2,
                max_width: Some(4.0),
                ..end
            },
            &count,
        );
        assert_eq!(v[0].lines, ["aaa", "bbb…"]);

        let middle = WrapOptions {
            truncate: Truncate::Middle,
            ..end
        };
        assert_eq!(
            wrap_variants("aaa bbb ccc ddd", &middle, &count)[0].lines,
            ["aaa…ddd"]
        );

        // `none` keeps the text within max_lines; lines may exceed max_width
        let none = WrapOptions {
            truncate: Truncate::None,
            max_lines: 2,
            max_width: Some(4.0),
            ..end
        };
        let v = wrap_variants("aaa bbb ccc ddd", &none, &count);
        assert_eq!(
            (v[0].lines.clone(), v[0].truncated),
            (vec!["aaa bbb".to_owned(), "ccc ddd".to_owned()], false)
        );

        let unbounded = WrapOptions {
            max_width: None,
            max_lines: 2,
            ..WrapOptions::default()
        };
        let lines: Vec<_> = wrap_variants("aaa bbb ccc", &unbounded, &count)
            .into_iter()
            .map(|v| v.lines)
            .collect();
        assert_eq!(lines, [vec!["aaa bbb ccc"], vec!["aaa bbb", "ccc"]]);
    }

    #[test]
    fn extra_variants() {
        let lines: Vec<_> = extra_wrap_variants("aaa bbb ccc", 3, &count)
            .into_iter()
            .map(|v| v.lines)
            .collect();
        assert_eq!(lines, [vec!["aaa bbb", "ccc"], vec!["aaa", "bbb", "ccc"]]);
        assert!(extra_wrap_variants("unbreakable", 3, &count).is_empty());
        let unbounded: Vec<_> = extra_wrap_variants("a b", usize::MAX, &count)
            .into_iter()
            .map(|v| v.lines)
            .collect();
        assert_eq!(unbounded, [vec!["a", "b"]]);
    }

    #[test]
    fn long_texts_are_measured_a_few_times_over() {
        let words = "lorem ipsum dolor sit amet ".repeat(400);
        let measured = std::cell::Cell::new(0);
        let measure = |s: &str| {
            measured.set(measured.get() + s.len());
            s.len() as f64
        };
        let most = 0.6 * words.len() as f64;
        let runs: [&dyn Fn(); 5] = [
            &|| drop(extra_wrap_variants(&words, 3, &measure)),
            &|| drop(greedy_wrap(&words, 40.0, &measure)),
            &|| drop(greedy_wrap(&"x".repeat(words.len()), 40.0, &measure)),
            &|| drop(truncate_end(&words, most, &measure)),
            &|| drop(truncate_middle(&words, most, 1, &measure)),
        ];
        for (i, run) in runs.iter().enumerate() {
            measured.set(0);
            run();
            let times = measured.get() / words.len();
            assert!(times < 20, "run {i} measured the text {times} times over");
        }
    }

    /// Host measurements that break the rule that a longer line is not narrower.
    #[test]
    fn any_widths_end_the_searches() {
        let text = "aa b ccc dd e ffff g";
        let letters = |lines: Vec<String>| lines.concat().replace(' ', "");
        for odd in [0.0, -1.0, f64::NAN, f64::INFINITY, 3.0] {
            let measure = |s: &str| match s.len() {
                3 | 6 | 9 => odd,
                n => n as f64,
            };
            for n in 1..5 {
                let lines = balanced_wrap(text, n, None, &measure);
                assert_eq!(letters(lines), "aabcccddeffffg");
                truncate_middle(text, 6.0, n, &measure);
            }
            assert_eq!(letters(greedy_wrap(text, 6.0, &measure)), "aabcccddeffffg");
            assert!(truncate_end(text, 6.0, &measure).ends_with('…'));
        }
        assert_eq!(truncate_end("", 6.0, &|_: &str| f64::NAN), "…");
    }
}
