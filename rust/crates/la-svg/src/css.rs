//! A small CSS parser for `<style>` elements and `style="…"` attributes. Mirrors `css.ts`.
//!
//! Supported: qualified rules with selectors from our subset (other rules are dropped as
//! CSS error recovery requires), declarations with `!important`, comments, and skipping of
//! at-rules (`@media`, `@font-face`, `@import`, `@keyframes`, ...) including their blocks.

use std::collections::BTreeMap;
use std::rc::Rc;

use crate::selector::{parse_selector_list, Complex, SelectorMode};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Decl {
    /// Lowercased property name.
    pub name: String,
    pub value: String,
    pub important: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct CssRule {
    pub selectors: Vec<Complex>,
    pub decls: Vec<Decl>,
}

/// The index of the closing quote of the string that starts at `i` (`b.len()` or more if it
/// is not closed).
fn string_end(b: &[u8], mut i: usize) -> usize {
    let quote = b[i];
    i += 1;
    while i < b.len() && b[i] != quote {
        i += if b[i] == b'\\' { 2 } else { 1 };
    }
    i
}

/// Removes `/* … */` comments (outside strings).
fn strip_comments(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    let mut run = 0;
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => i = (string_end(b, i) + 1).min(b.len()),
            b'/' if b.get(i + 1) == Some(&b'*') => {
                out.push_str(&s[run..i]);
                out.push(' ');
                i = match s[i + 2..].find("*/") {
                    Some(k) => i + 2 + k + 2,
                    None => b.len(),
                };
                run = i;
            }
            _ => i += 1,
        }
    }
    out.push_str(&s[run..]);
    out
}

/// Index of the first `target` byte at nesting level 0 (outside strings, (), [] and {}),
/// starting at `i`; `b.len()` if none.
pub(crate) fn find_top(b: &[u8], mut i: usize, targets: &[u8]) -> usize {
    let mut depth = 0usize;
    while i < b.len() {
        let x = b[i];
        if depth == 0 && targets.contains(&x) {
            return i;
        }
        match x {
            b'"' | b'\'' => i = string_end(b, i),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        i += 1;
    }
    b.len()
}

/// The custom properties (`--name`) of an element, some without a value, and those that it
/// inherits.
#[derive(Debug, Default)]
pub(crate) struct Vars {
    pub own: BTreeMap<String, Option<String>>,
    pub parent: Option<Rc<Vars>>,
}

impl Vars {
    fn get(&self, name: &str) -> Option<&str> {
        let mut at = self;
        loop {
            match at.own.get(name) {
                Some(value) => return value.as_deref(),
                None => at = at.parent.as_deref()?,
            }
        }
    }
}

/// Frees the chain in a loop: it is as long as the document is deep.
impl Drop for Vars {
    fn drop(&mut self) {
        let mut next = self.parent.take();
        while let Some(mut vars) = next.and_then(Rc::into_inner) {
            next = vars.parent.take();
        }
    }
}

/// How deep the values of custom properties may refer to one another.
const MAX_VAR_DEPTH: u32 = 8;

/// How much text (UTF-16 units) may be read for one value, with that of all its `var()`s.
const MAX_VAR_TEXT: usize = 10_000;

/// `value` with its `var(--name, fallback)`s replaced; `None` when one of them has no value.
pub(crate) fn substitute(value: &str, vars: &Vars) -> Option<String> {
    replace_vars(value, vars, MAX_VAR_DEPTH, &mut { MAX_VAR_TEXT })
}

fn replace_vars(value: &str, vars: &Vars, depth: u32, left: &mut usize) -> Option<String> {
    *left -= value.encode_utf16().take(*left).count();
    if *left == 0 {
        return None;
    }
    let b = value.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    while let Some(k) = value[i..].find("var(") {
        let open = i + k + 4;
        let end = find_top(b, open, b")");
        let comma = find_top(&b[..end], open, b",");
        let inner = depth.checked_sub(1)?;
        let name = value[open..comma].trim_matches(|c: char| c.is_ascii_whitespace());
        let own = vars
            .get(name)
            .and_then(|v| replace_vars(v, vars, inner, left));
        out.push_str(&value[i..open - 4]);
        out.push_str(&match own {
            Some(v) => v,
            None => replace_vars(value.get(comma + 1..end)?, vars, inner, left)?,
        });
        i = (end + 1).min(value.len());
    }
    out.push_str(&value[i..]);
    Some(out)
}

/// Given `b[open] == '{'`, returns the index of the matching `}` (or `b.len()`).
fn block_end(b: &[u8], open: usize) -> usize {
    let mut depth = 0usize;
    let mut i = open;
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => i = string_end(b, i),
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return i;
                }
            }
            _ => {}
        }
        i += 1;
    }
    b.len()
}

#[inline]
fn is_css_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0C)
}

/// Parses a style sheet. Rules whose selector is invalid (or outside our subset) are
/// dropped; their declarations never apply.
pub(crate) fn parse_stylesheet(text: &str) -> Vec<CssRule> {
    let s = strip_comments(text);
    let b = s.as_bytes();
    let mut rules = Vec::new();
    let mut i = 0;
    loop {
        while i < b.len() && is_css_ws(b[i]) {
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        if s[i..].starts_with("<!--") {
            i += 4;
            continue;
        }
        if s[i..].starts_with("-->") {
            i += 3;
            continue;
        }
        if b[i] == b'@' {
            let k = find_top(b, i, b";{");
            if k >= b.len() {
                break;
            }
            i = if b[k] == b';' {
                k + 1
            } else {
                block_end(b, k) + 1
            };
            continue;
        }
        let k = find_top(b, i, b"{");
        if k >= b.len() {
            break;
        }
        let end = block_end(b, k);
        let prelude = &s[i..k];
        let body = &s[k + 1..end.min(b.len())];
        if let Ok(list) = parse_selector_list(prelude, SelectorMode::Css) {
            let decls = parse_declarations(body);
            if !decls.is_empty() {
                rules.push(CssRule {
                    selectors: list.selectors,
                    decls,
                });
            }
        }
        i = end + 1;
    }
    rules
}

/// Parses a declaration list (`fill: red; stroke: blue !important`).
pub(crate) fn parse_declarations(text: &str) -> Vec<Decl> {
    let owned;
    let text = if text.contains("/*") {
        owned = strip_comments(text);
        owned.as_str()
    } else {
        text
    };
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let end = find_top(b, i, b";");
        let part = &text[i..end];
        i = end + 1;
        let pb = part.as_bytes();
        let colon = find_top(pb, 0, b":");
        if colon >= pb.len() {
            continue;
        }
        let name = part[..colon].trim_matches(|c: char| c.is_ascii() && is_css_ws(c as u8));
        if name.is_empty()
            || !name
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_')
        {
            continue;
        }
        let mut value =
            part[colon + 1..].trim_matches(|c: char| c.is_ascii() && is_css_ws(c as u8));
        let mut important = false;
        if let Some(bang) = value.rfind('!') {
            let tail = value[bang + 1..].trim_matches(|c: char| c.is_ascii() && is_css_ws(c as u8));
            if tail.eq_ignore_ascii_case("important") {
                important = true;
                value = value[..bang].trim_matches(|c: char| c.is_ascii() && is_css_ws(c as u8));
            }
        }
        if value.is_empty() {
            continue;
        }
        out.push(Decl {
            name: if name.starts_with("--") {
                name.to_string()
            } else {
                name.to_ascii_lowercase()
            },
            value: value.to_string(),
            important,
        });
    }
    out
}
