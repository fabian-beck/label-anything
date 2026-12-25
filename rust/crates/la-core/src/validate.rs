//! `validate(problem)`: structured errors with JSON pointers (ADR architecture/validation).
//!
//! The syntax check interprets the embedded `spec/schema/problem.v1.json` (the keywords
//! of JSON Schema 2020-12 that the schema uses), so the schema stays the single source
//! of truth. Semantic checks (ids, references, expressions, unknown classes, …) follow.
//! The TypeScript implementation is a line-by-line port.

use crate::generated::spec_data::{PRESETS, PROBLEM_SCHEMA_JSON};
use crate::math::{maxf, minf};
use serde::Serialize;
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

/// One validation error or warning.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[non_exhaustive]
pub struct Issue {
    pub pointer: String,
    pub code: String,
    pub message: String,
}

impl Issue {
    pub fn new(pointer: impl Into<String>, code: &str, message: impl Into<String>) -> Issue {
        Issue {
            pointer: pointer.into(),
            code: code.to_string(),
            message: message.into(),
        }
    }
}

/// `pointer code: message`; the pointer of the problem itself is written `/`.
impl std::fmt::Display for Issue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let pointer = if self.pointer.is_empty() {
            "/"
        } else {
            &self.pointer
        };
        write!(f, "{pointer} {}: {}", self.code, self.message)
    }
}

/// Result of `validate`.
#[derive(Clone, Debug, Default, Serialize)]
#[non_exhaustive]
pub struct Report {
    pub valid: bool,
    pub errors: Vec<Issue>,
    pub warnings: Vec<Issue>,
}

/// Reserved obstacle classes.
pub const RESERVED_CLASSES: [&str; 7] = [
    "items",
    "labels",
    "leaders",
    "canvas_edge",
    "points",
    "ink",
    "text",
];

/// The interpreter of the embedded schema.
fn interp() -> &'static Interp<'static> {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    static INTERP: OnceLock<Interp<'static>> = OnceLock::new();
    INTERP.get_or_init(|| {
        Interp::new(SCHEMA.get_or_init(|| {
            serde_json::from_str(PROBLEM_SCHEMA_JSON).expect("embedded schema is valid JSON")
        }))
    })
}

/// Escape one JSON-pointer reference token (RFC 6901).
pub fn ptr_token(s: &str) -> String {
    s.replace('~', "~0").replace('/', "~1")
}

/// Append a token to a pointer.
pub fn ptr_join(base: &str, token: &str) -> String {
    let mut p = String::with_capacity(base.len() + token.len() + 1);
    p.push_str(base);
    p.push('/');
    p.push_str(&ptr_token(token));
    p
}

/// Validate a problem given as JSON text.
pub fn validate_str(text: &str) -> Report {
    match serde_json::from_str::<Value>(text) {
        Ok(v) => validate(&v),
        Err(e) => Report {
            valid: false,
            errors: vec![Issue::new("", "parse", format!("invalid JSON: {e}"))],
            warnings: vec![],
        },
    }
}

/// Validate a problem value.
pub fn validate(problem: &Value) -> Report {
    let mut errors = Issues::default();
    let interp = interp();
    interp.check(
        &interp.root,
        problem,
        &Path::Root(""),
        false,
        false,
        &mut Sink::Collect(&mut errors),
    );
    let mut warnings = Issues::default();
    if !errors.full() {
        semantic(problem, &mut errors, &mut warnings);
    }
    let errors = errors.listed("errors");
    Report {
        valid: errors.is_empty(),
        errors,
        warnings: warnings.listed("warnings"),
    }
}

/// The most errors, and the most warnings, that a report lists (ADR architecture/validation).
const MAX_ISSUES: usize = 1000;

/// The issues found so far, at most one more than a report lists.
#[derive(Default)]
struct Issues(Vec<Issue>);

impl Issues {
    fn push(&mut self, issue: Issue) {
        if !self.full() {
            self.0.push(issue);
        }
    }

    /// Whether there are more issues than a report lists.
    fn full(&self) -> bool {
        self.0.len() > MAX_ISSUES
    }

    /// In the order of a report, one for each pointer and code; a last one says when there
    /// are more.
    fn listed(self, what: &str) -> Vec<Issue> {
        let full = self.full();
        let mut issues = self.0;
        issues.truncate(MAX_ISSUES);
        issues.sort();
        issues.dedup_by(|a, b| a.pointer == b.pointer && a.code == b.code);
        if full {
            let message = format!("there are more {what}: a report lists the first {MAX_ISSUES}");
            issues.push(Issue::new("", "limit", message));
        }
        issues
    }
}

// ---------------------------------------------------------------------------------------
// Schema interpreter
// ---------------------------------------------------------------------------------------

struct Interp<'s> {
    root: Schema<'s>,
    /// The schemas in `$defs`, which every `$ref` leads to.
    defs: Vec<(&'s str, Schema<'s>)>,
}

/// A schema. Its keywords are read once, on first use: all items of a problem are checked
/// against the same few schemas.
struct Schema<'s> {
    src: &'s Value,
    kw: OnceLock<Box<Kw<'s>>>,
}

impl<'s> Schema<'s> {
    fn new(src: &'s Value) -> Schema<'s> {
        let kw = OnceLock::new();
        Schema { src, kw }
    }

    /// The schemas of a list.
    fn list(v: &'s Value) -> Vec<Schema<'s>> {
        v.as_array().into_iter().flatten().map(Self::new).collect()
    }

    /// The schemas of an object, by name.
    fn by_name(v: &'s Value) -> Vec<(&'s str, Schema<'s>)> {
        let of = v.as_object().into_iter().flatten();
        of.map(|(k, v)| (k.as_str(), Self::new(v))).collect()
    }
}

/// A lazily materialized JSON pointer (built only when an error is reported).
#[derive(Clone, Copy)]
enum Path<'p> {
    Root(&'p str),
    Key(&'p Path<'p>, &'p str),
    Idx(&'p Path<'p>, usize),
}

impl Path<'_> {
    fn render(&self) -> String {
        let mut segs: Vec<String> = Vec::new();
        let mut cur = self;
        let root = loop {
            match cur {
                Path::Root(r) => break *r,
                Path::Key(p, k) => {
                    segs.push(ptr_token(k));
                    cur = p;
                }
                Path::Idx(p, i) => {
                    segs.push(i.to_string());
                    cur = p;
                }
            }
        };
        let mut out = root.to_string();
        for s in segs.iter().rev() {
            out.push('/');
            out.push_str(s);
        }
        out
    }
}

/// The known property `k` was most likely meant as: equal up to ASCII case, `_` and `-`,
/// else within an edit distance of a third of its length; ties go to the alphabetically
/// first. Else the only one of which `k` is the first letter, or which is that of `k`
/// (`w` for `width`).
fn suggest<'a>(k: &str, known: impl Iterator<Item = &'a str> + Clone) -> Option<&'a str> {
    let norm = |s: &str| -> Vec<char> {
        s.chars()
            .filter(|&c| c != '_' && c != '-')
            .map(|c| c.to_ascii_lowercase())
            .collect()
    };
    let a = norm(k);
    let limit = a.len() / 3;
    let mut best: Option<(usize, &str)> = None;
    for cand in known.clone() {
        let b = norm(cand);
        if a.len().abs_diff(b.len()) > limit {
            continue;
        }
        let d = edit_distance(&a, &b);
        if d <= limit && best.is_none_or(|(bd, bs)| d < bd || (d == bd && cand < bs)) {
            best = Some((d, cand));
        }
    }
    let letter = |s: &&str| {
        let b = norm(s);
        a.len().min(b.len()) == 1 && a[0] == b[0]
    };
    best.map(|(_, s)| s).or_else(|| {
        let mut initials = known.filter(letter);
        let only = initials.next();
        only.filter(|_| initials.next().is_none())
    })
}

/// The message for a property `k` that is none of the `known` ones.
fn unknown_property<'a>(k: &str, known: impl Iterator<Item = &'a str> + Clone) -> String {
    match suggest(k, known) {
        Some(s) => format!("unknown property '{k}' (did you mean '{s}'?)"),
        None => format!("unknown property '{k}'"),
    }
}

/// Edit distance of two code point sequences: insertions, deletions, substitutions and
/// swaps of two neighbours (`widht`) cost 1 (optimal string alignment).
fn edit_distance(a: &[char], b: &[char]) -> usize {
    let w = b.len() + 1;
    let mut d: Vec<usize> = vec![0; (a.len() + 1) * w];
    for (j, x) in d.iter_mut().enumerate().take(w) {
        *x = j;
    }
    for i in 1..=a.len() {
        d[i * w] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (d[(i - 1) * w + j - 1] + cost)
                .min(d[(i - 1) * w + j] + 1)
                .min(d[i * w + j - 1] + 1);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(d[(i - 2) * w + j - 2] + 1);
            }
            d[i * w + j] = v;
        }
    }
    d[a.len() * w + b.len()]
}

fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn type_is(t: &str, v: &Value) -> bool {
    match t {
        "integer" => v.as_f64().map(|f| f.fract() == 0.0).unwrap_or(false),
        "number" => v.is_number(),
        other => type_name(v) == other,
    }
}

fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| json_eq(p, q))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).map(|w| json_eq(v, w)).unwrap_or(false))
        }
        _ => a == b,
    }
}

fn short(v: &Value) -> String {
    let s = v.to_string();
    if s.len() > 60 {
        format!(
            "{}…",
            &s[..s.char_indices().nth(57).map(|c| c.0).unwrap_or(s.len())]
        )
    } else {
        s
    }
}

/// Where errors go: collected with pointers, or just "did anything fail" (fail fast).
enum Sink<'o> {
    Collect(&'o mut Issues),
    Quick(bool),
}

impl Sink<'_> {
    #[inline]
    fn err(&mut self, ptr: &Path, code: &str, msg: impl FnOnce() -> String) {
        match self {
            Sink::Collect(v) => v.push(Issue::new(ptr.render(), code, msg())),
            Sink::Quick(f) => *f = true,
        }
    }
    #[inline]
    fn push(&mut self, issue: Issue) {
        match self {
            Sink::Collect(v) => v.push(issue),
            Sink::Quick(f) => *f = true,
        }
    }
    /// Whether further errors make no difference.
    #[inline]
    fn done(&self) -> bool {
        match self {
            Sink::Collect(v) => v.full(),
            Sink::Quick(failed) => *failed,
        }
    }
}

/// The keywords of a schema object (an empty list: none is given).
#[derive(Default)]
struct Kw<'s> {
    /// The position in [`Interp::defs`], and whether it is one of the lengths.
    r#ref: Option<(usize, bool)>,
    r#type: Option<&'s Value>,
    r#const: Option<&'s Value>,
    r#enum: Option<&'s [Value]>,
    minimum: Option<f64>,
    maximum: Option<f64>,
    exclusive_minimum: Option<f64>,
    exclusive_maximum: Option<f64>,
    min_length: Option<u64>,
    pattern: Option<&'s str>,
    /// `pattern` once a string was matched (`None`: it is no pattern).
    regex: OnceLock<Option<regex_lite::Regex>>,
    min_items: Option<u64>,
    max_items: Option<u64>,
    prefix_items: Vec<Schema<'s>>,
    items: Option<Schema<'s>>,
    /// `items` is `#/$defs/point`.
    points: bool,
    unique_items: bool,
    required: Vec<&'s str>,
    properties: Vec<(&'s str, Schema<'s>)>,
    additional_properties: Option<Schema<'s>>,
    property_names: Option<Schema<'s>>,
    dependent_required: Vec<(&'s str, Vec<&'s str>)>,
    all_of: Vec<Schema<'s>>,
    any_of: Vec<Schema<'s>>,
    one_of: Vec<Schema<'s>>,
    unevaluated_properties: Option<Schema<'s>>,
}

impl<'s> Kw<'s> {
    /// The schema of property `k`.
    fn property(&self, k: &str) -> Option<&Schema<'s>> {
        let mut of = self.properties.iter();
        of.find(|(name, _)| *name == k).map(|(_, s)| s)
    }

    /// Whether `s` matches `pattern`.
    fn matches(&self, pattern: &str, s: &str) -> bool {
        self.regex
            .get_or_init(|| regex_lite::Regex::new(pattern).ok())
            .as_ref()
            .is_none_or(|r| r.is_match(s))
    }
}

/// The strings of a list.
fn strings(v: &Value) -> Vec<&str> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str())
        .collect()
}

impl<'s> Interp<'s> {
    fn new(root: &'s Value) -> Interp<'s> {
        Interp {
            root: Schema::new(root),
            defs: Schema::by_name(&root["$defs"]),
        }
    }

    /// The keywords of the schema `s`.
    fn read(&self, s: &'s Value) -> Kw<'s> {
        let mut k = Kw::default();
        for (key, v) in s.as_object().into_iter().flatten() {
            match key.as_str() {
                "$ref" => {
                    let name = v.as_str().and_then(|r| r.strip_prefix("#/$defs/"));
                    let at = self.defs.iter().position(|d| Some(d.0) == name);
                    let length = name == Some("length") || name == Some("nonNegLength");
                    k.r#ref = at.map(|i| (i, length));
                }
                "type" => k.r#type = Some(v),
                "const" => k.r#const = Some(v),
                "enum" => k.r#enum = v.as_array().map(Vec::as_slice),
                "minimum" => k.minimum = v.as_f64(),
                "maximum" => k.maximum = v.as_f64(),
                "exclusiveMinimum" => k.exclusive_minimum = v.as_f64(),
                "exclusiveMaximum" => k.exclusive_maximum = v.as_f64(),
                "minLength" => k.min_length = v.as_u64(),
                "pattern" => k.pattern = v.as_str(),
                "minItems" => k.min_items = v.as_u64(),
                "maxItems" => k.max_items = v.as_u64(),
                "prefixItems" => k.prefix_items = Schema::list(v),
                "items" => {
                    k.items = Some(Schema::new(v));
                    k.points = v["$ref"] == "#/$defs/point";
                }
                "uniqueItems" => k.unique_items = v == &Value::Bool(true),
                "required" => k.required = strings(v),
                "properties" => k.properties = Schema::by_name(v),
                "additionalProperties" => k.additional_properties = Some(Schema::new(v)),
                "propertyNames" => k.property_names = Some(Schema::new(v)),
                "dependentRequired" => {
                    let of = v.as_object().into_iter().flatten();
                    k.dependent_required = of.map(|(k, v)| (k.as_str(), strings(v))).collect();
                }
                "allOf" => k.all_of = Schema::list(v),
                "anyOf" => k.any_of = Schema::list(v),
                "oneOf" => k.one_of = Schema::list(v),
                "unevaluatedProperties" => k.unevaluated_properties = Some(Schema::new(v)),
                _ => {}
            }
        }
        k
    }

    /// Fail-fast validity of `v` against `s` (no error objects).
    fn valid(&self, s: &Schema<'s>, v: &Value, unit: bool) -> bool {
        let mut q = Sink::Quick(false);
        self.check(s, v, &Path::Root(""), unit, false, &mut q);
        !q.done()
    }

    /// Property names evaluated by `s` at `v` (for `unevaluatedProperties`); `v` is valid.
    fn evaluated_of<'v>(&self, s: &Schema<'s>, v: &'v Value, unit: bool) -> Vec<&'v str> {
        let mut errors = Issues::default();
        self.check(
            s,
            v,
            &Path::Root(""),
            unit,
            true,
            &mut Sink::Collect(&mut errors),
        )
    }

    /// Check `v` against schema `s`. When `collect` is set, returns the property names
    /// evaluated at this location (for `unevaluatedProperties`). In `Quick` mode returns
    /// as soon as anything fails.
    fn check<'v>(
        &self,
        s: &Schema<'s>,
        v: &'v Value,
        ptr: &Path,
        unit: bool,
        collect: bool,
        sink: &mut Sink,
    ) -> Vec<&'v str> {
        let mut evaluated: Vec<&'v str> = Vec::new();
        if s.src == &Value::Bool(false) {
            sink.err(ptr, "invalid_value", || "value not allowed here".into());
            return evaluated;
        }
        let k = s.kw.get_or_init(|| Box::new(self.read(s.src)));
        let need = collect || k.unevaluated_properties.is_some();
        if let Some((i, length)) = k.r#ref {
            let ev = self.check(&self.defs[i].1, v, ptr, unit || length, need, sink);
            if sink.done() {
                return evaluated;
            }
            if need {
                evaluated.extend(ev);
            }
        }
        if let Some(t) = k.r#type {
            let ok = match t {
                Value::String(t) => type_is(t, v),
                Value::Array(ts) => ts.iter().filter_map(|t| t.as_str()).any(|t| type_is(t, v)),
                _ => true,
            };
            if !ok {
                sink.err(ptr, "type", || {
                    let want = match t {
                        Value::String(t) => t.clone(),
                        Value::Array(ts) => ts
                            .iter()
                            .filter_map(|t| t.as_str())
                            .collect::<Vec<_>>()
                            .join(" or "),
                        _ => String::new(),
                    };
                    format!("expected {want}, got {}", type_name(v))
                });
                return evaluated;
            }
        }
        if let Some(c) = k.r#const {
            if !json_eq(c, v) {
                sink.err(ptr, "const", || format!("must be {}", short(c)));
                if sink.done() {
                    return evaluated;
                }
            }
        }
        if let Some(e) = k.r#enum {
            if !e.iter().any(|x| json_eq(x, v)) {
                sink.err(ptr, "enum", || not_in_enum(e, v));
                if sink.done() {
                    return evaluated;
                }
            }
        }
        match v {
            Value::Number(n) => {
                let x = n.as_f64().unwrap_or(0.0);
                let mut bound = |bad: fn(&f64, &f64) -> bool, msg: &str, m: Option<f64>| {
                    if let Some(m) = m.filter(|m| bad(&x, m)) {
                        sink.err(ptr, "range", || format!("must be {msg} {m}"));
                    }
                };
                bound(f64::lt, ">=", k.minimum);
                bound(f64::gt, "<=", k.maximum);
                bound(f64::le, ">", k.exclusive_minimum);
                bound(f64::ge, "<", k.exclusive_maximum);
            }
            Value::String(st) => {
                if let Some(m) = k.min_length {
                    if (st.chars().count() as u64) < m {
                        sink.err(ptr, "length", || {
                            format!("must have at least {m} characters")
                        });
                    }
                }
                if let Some(p) = k.pattern {
                    if !k.matches(p, st) {
                        let code = if unit { "unit" } else { "pattern" };
                        sink.err(ptr, code, || {
                            if unit {
                                format!(
                                    "invalid length {}: use a number (px) or <number>px|pt|em",
                                    short(v)
                                )
                            } else {
                                format!("{} does not match {p}", short(v))
                            }
                        });
                    }
                }
            }
            Value::Array(a) => {
                if let Some(m) = k.min_items {
                    if (a.len() as u64) < m {
                        sink.err(ptr, "length", || format!("must have at least {m} items"));
                    }
                }
                if let Some(m) = k.max_items {
                    if (a.len() as u64) > m {
                        sink.err(ptr, "length", || format!("must have at most {m} items"));
                    }
                }
                if sink.done() {
                    return evaluated;
                }
                for (i, (ps, item)) in k.prefix_items.iter().zip(a).enumerate() {
                    self.check(ps, item, &Path::Idx(ptr, i), unit, false, sink);
                    if sink.done() {
                        return evaluated;
                    }
                }
                if let Some(is) = &k.items {
                    for (i, item) in a.iter().enumerate().skip(k.prefix_items.len()) {
                        // fast path for the common `[x, y]` point arrays
                        if k.points {
                            if let Value::Array(xy) = item {
                                if xy.len() == 2 && xy[0].is_number() && xy[1].is_number() {
                                    continue;
                                }
                            }
                        }
                        self.check(is, item, &Path::Idx(ptr, i), unit, false, sink);
                        if sink.done() {
                            return evaluated;
                        }
                    }
                }
                // (all of these lists are lists of names)
                if k.unique_items {
                    let mut seen = BTreeSet::new();
                    let again = |x: &'v Value| x.as_str().is_some_and(|name| !seen.insert(name));
                    if let Some(i) = a.iter().position(again) {
                        sink.err(&Path::Idx(ptr, i), "unique", || "duplicate entry".into());
                    }
                }
            }
            Value::Object(m) => {
                for r in &k.required {
                    if !m.contains_key(*r) {
                        sink.err(&Path::Key(ptr, r), "required", || {
                            format!("missing required property '{r}'")
                        });
                    }
                }
                if sink.done() {
                    return evaluated;
                }
                // the properties the schema names, then the others
                let mut others = Vec::new();
                for (key, val) in m {
                    let Some(ps) = k.property(key) else {
                        if k.additional_properties.is_some() {
                            others.push((key, val));
                        }
                        continue;
                    };
                    self.check(ps, val, &Path::Key(ptr, key), false, false, sink);
                    if sink.done() {
                        return evaluated;
                    }
                    if need {
                        evaluated.push(key.as_str());
                    }
                }
                if let Some(ap) = &k.additional_properties {
                    for (key, val) in others {
                        if ap.src == &Value::Bool(false) {
                            sink.err(&Path::Key(ptr, key), "unknown_property", || {
                                unknown_property(key, k.properties.iter().map(|(name, _)| *name))
                            });
                        } else {
                            self.check(ap, val, &Path::Key(ptr, key), false, false, sink);
                        }
                        if sink.done() {
                            return evaluated;
                        }
                        if need {
                            evaluated.push(key.as_str());
                        }
                    }
                }
                if let Some(pn) = &k.property_names {
                    for k in m.keys() {
                        self.check(
                            pn,
                            &Value::String(k.clone()),
                            &Path::Key(ptr, k),
                            false,
                            false,
                            sink,
                        );
                        if sink.done() {
                            return evaluated;
                        }
                    }
                }
                for (k, deps) in &k.dependent_required {
                    if m.contains_key(*k) {
                        for d in deps {
                            if !m.contains_key(*d) {
                                sink.err(&Path::Key(ptr, d), "required", || {
                                    format!("'{d}' is required when '{k}' is given")
                                });
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        if sink.done() {
            return evaluated;
        }
        for sub in &k.all_of {
            let ev = self.check(sub, v, ptr, unit, need, sink);
            if sink.done() {
                return evaluated;
            }
            if need {
                evaluated.extend(ev);
            }
        }
        let any = &k.any_of;
        if !any.is_empty() {
            let mut valid = any.iter().filter(|s| self.valid(s, v, unit)).peekable();
            if valid.peek().is_none() {
                if let Sink::Quick(failed) = sink {
                    *failed = true;
                    return evaluated;
                }
                if required_only(any) {
                    let first = any[0].src["required"][0].as_str().unwrap_or("");
                    let names = required_names(any);
                    sink.push(Issue::new(
                        ptr_join(&ptr.render(), first),
                        "required",
                        format!("one of {names} is required"),
                    ));
                } else {
                    evaluated.extend(self.push_best(any, v, ptr, unit, need, sink));
                }
            } else if need {
                for s in valid {
                    evaluated.extend(self.evaluated_of(s, v, unit));
                }
            }
        }
        let one = &k.one_of;
        if !one.is_empty() {
            let mut valid = one.iter().filter(|s| self.valid(s, v, unit));
            match (valid.next(), valid.next()) {
                (Some(s), None) => {
                    if need {
                        evaluated.extend(self.evaluated_of(s, v, unit));
                    }
                }
                (None, _) => {
                    if let Sink::Quick(failed) = sink {
                        *failed = true;
                        return evaluated;
                    }
                    if required_only(one) {
                        sink.push(Issue::new(
                            ptr.render(),
                            "exclusive",
                            format!("exactly one of {} is required", required_names(one)),
                        ));
                    } else {
                        evaluated.extend(self.push_best(one, v, ptr, unit, need, sink));
                    }
                }
                _ => {
                    sink.err(ptr, "exclusive", || {
                        if required_only(one) {
                            format!("only one of {} may be given", required_names(one))
                        } else {
                            "value matches more than one alternative".to_string()
                        }
                    });
                    if sink.done() {
                        return evaluated;
                    }
                }
            }
        }
        if let (Some(up), Value::Object(m)) = (&k.unevaluated_properties, v) {
            for (k, val) in m {
                if evaluated.contains(&k.as_str()) {
                    continue;
                }
                if up.src == &Value::Bool(false) {
                    sink.err(&Path::Key(ptr, k), "unknown_property", || {
                        unknown_property(k, self.names(s, v).into_iter())
                    });
                } else {
                    self.check(up, val, &Path::Key(ptr, k), false, false, sink);
                }
                if sink.done() {
                    return evaluated;
                }
                evaluated.push(k.as_str());
            }
        }
        evaluated
    }

    /// Reports the errors of the most plausible of the alternatives `alts`, all of which
    /// failed; returns the property names it evaluates (`need`), or all when none is meant.
    fn push_best<'v>(
        &self,
        alts: &[Schema<'s>],
        v: &'v Value,
        ptr: &Path,
        unit: bool,
        need: bool,
        sink: &mut Sink,
    ) -> Vec<&'v str> {
        let mut names = Vec::new();
        let mut errors_of = |s| {
            let mut errs = Issues::default();
            names.push(self.check(s, v, ptr, unit, need, &mut Sink::Collect(&mut errs)));
            errs.0
        };
        let results = alts.iter().map(&mut errors_of).collect();
        let (best, errors) = best_alternative(results, v, &ptr.render());
        for e in errors {
            sink.push(e);
        }
        match (best, v) {
            (Some(i), _) => names.swap_remove(i),
            (None, Value::Object(m)) => m.keys().map(String::as_str).collect(),
            _ => Vec::new(),
        }
    }

    /// The properties that `s` knows for the object `v`: of its alternatives, those of the
    /// one with the `type` or `shape` of `v`.
    fn names(&self, s: &Schema<'s>, v: &Value) -> Vec<&'s str> {
        let k = s.kw.get_or_init(|| Box::new(self.read(s.src)));
        let other = |(name, p): &(&str, Schema)| p.src.get("const").is_some_and(|c| *c != v[*name]);
        if k.properties.iter().any(other) {
            return Vec::new();
        }
        let mut names: Vec<&str> = k.properties.iter().map(|(name, _)| *name).collect();
        let to = k.r#ref.map(|(i, _)| &self.defs[i].1);
        for sub in to.into_iter().chain(&k.all_of).chain(&k.one_of) {
            names.extend(self.names(sub, v));
        }
        names
    }
}

/// The message for a value `v` outside the enum `e`.
fn not_in_enum(e: &[Value], v: &Value) -> String {
    let list = e.iter().map(short).collect::<Vec<_>>().join(", ");
    let near = v
        .as_str()
        .and_then(|s| suggest(s, e.iter().filter_map(|x| x.as_str())));
    match near {
        Some(n) => format!("must be one of {list} (did you mean \"{n}\"?)"),
        None => format!("must be one of {list}"),
    }
}

/// The values that an error of the code `const` or `enum` asks for.
fn wanted(e: &Issue) -> Option<Vec<Value>> {
    let list = e.message.strip_prefix("must be ")?;
    let list = list.strip_prefix("one of ").unwrap_or(list);
    let list = list.split(" (did you mean").next()?;
    serde_json::from_str(&format!("[{list}]")).ok()
}

fn required_only(alts: &[Schema]) -> bool {
    alts.iter().all(|a| {
        a.src
            .as_object()
            .is_some_and(|o| o.len() == 1 && o.contains_key("required"))
    })
}

fn required_names(alts: &[Schema]) -> String {
    let names = |a: &Schema| strings(&a.src["required"]).join("+");
    alts.iter().map(names).collect::<Vec<_>>().join(" | ")
}

/// The most plausible of the failed alternatives for the value `v`, and its errors: no type
/// error at the location, the `type` or `shape` of `v`, then the fewest errors; ties → first.
/// None is meant when `v` has the `type` or `shape` of none: then that is the error, and what
/// may stand for it.
fn best_alternative(results: Vec<Vec<Issue>>, v: &Value, ptr: &str) -> (Option<usize>, Vec<Issue>) {
    let tags = ["type", "shape"].map(|tag| (tag, ptr_join(ptr, tag)));
    let is_tag = |e: &&Issue| {
        tags.iter().any(|(_, at)| *at == e.pointer)
            && matches!(&*e.code, "const" | "enum" | "required")
    };
    for (tag, at) in &tags {
        let own = |errs: &Vec<Issue>| errs.iter().find(|e| is_tag(e) && e.pointer == *at).cloned();
        let Some(mut errs) = results.iter().map(own).collect::<Option<Vec<_>>>() else {
            continue;
        };
        if v.get(tag).is_none() {
            errs.truncate(1);
            let meant = |k: &&String| {
                suggest(k, [*tag].into_iter()).is_some() || (*tag, k.as_str()) == ("shape", "type")
            };
            if let Some(k) = v.as_object().and_then(|m| m.keys().filter(meant).min()) {
                let message = format!("unknown property '{k}' (did you mean '{tag}'?)");
                errs.push(Issue::new(ptr_join(ptr, k), "unknown_property", message));
            }
            return (None, errs);
        }
        let all: Vec<Value> = errs.iter().filter_map(wanted).flatten().collect();
        let message = not_in_enum(&all, &v[*tag]);
        return (None, vec![Issue::new(at.as_str(), "enum", message)]);
    }
    let mut best: Option<((bool, bool, usize), usize)> = None;
    // the types of the alternatives that failed on the value's type alone
    let other_types: Vec<String> = results
        .iter()
        .filter_map(|errs| match errs.as_slice() {
            [e] if e.pointer == ptr && e.code == "type" => e
                .message
                .strip_prefix("expected ")
                .and_then(|m| m.split_once(", got "))
                .map(|(want, _)| want.to_string()),
            _ => None,
        })
        .collect();
    // (a list or an object is of another type than every value of an enum)
    let composite = v.is_array() || v.is_object();
    for (i, errs) in results.iter().enumerate() {
        let root_type = errs.iter().any(|e| {
            e.pointer == ptr
                && (e.code == "type" || composite && matches!(&*e.code, "enum" | "const"))
        });
        let score = (root_type, errs.iter().any(|e| is_tag(&e)), errs.len());
        if best.as_ref().is_none_or(|b| score < b.0) {
            best = Some((score, i));
        }
    }
    let Some((_, i)) = best else {
        return (None, vec![]);
    };
    let mut out = results.into_iter().nth(i).unwrap_or_default();
    // a value outside an enum, where other alternatives take other types: name them too
    // (`must be one of "hard", "ignore", or a number`)
    if let [e] = out.as_mut_slice() {
        if e.pointer == ptr && e.code == "enum" {
            for t in &other_types {
                e.message = match e.message.split_once(" (did you mean") {
                    Some((head, tail)) => {
                        format!("{head}, or {} (did you mean{tail}", with_article(t))
                    }
                    None => format!("{}, or {}", e.message, with_article(t)),
                };
            }
        }
    }
    (Some(i), out)
}

/// `a number`, `an integer`, `null`.
fn with_article(t: &str) -> String {
    match t {
        "null" => t.to_string(),
        _ if t.starts_with(['a', 'e', 'i', 'o', 'u']) => format!("an {t}"),
        _ => format!("a {t}"),
    }
}

// ---------------------------------------------------------------------------------------
// Semantic checks
// ---------------------------------------------------------------------------------------

/// The longest text of a label, in code points (spec §5.1).
const MAX_TEXT_LENGTH: usize = 10_000;

/// The value at `/k1/k2`.
fn get_path<'v>(v: &'v Value, k1: &str, k2: &str) -> Option<&'v Value> {
    v.get(k1)?.get(k2)
}

fn semantic(p: &Value, errors: &mut Issues, warnings: &mut Issues) {
    let Some(root) = p.as_object() else { return };
    let items = root.get("items").and_then(|v| v.as_array());
    // ids
    let mut ids: BTreeMap<Cow<str>, usize> = BTreeMap::new();
    if let Some(items) = items {
        for (i, it) in items.iter().enumerate() {
            let given = it.get("id").and_then(|v| v.as_str());
            let id = given.map_or_else(|| Cow::Owned(i.to_string()), Cow::Borrowed);
            if let Some(&first) = ids.get(&id) {
                errors.push(Issue::new(
                    format!("/items/{i}{}", given.map_or("", |_| "/id")),
                    "duplicate_id",
                    format!("id '{id}' is already used by item {first}"),
                ));
            } else {
                ids.insert(id, i);
            }
        }
        for (i, it) in items.iter().enumerate() {
            if let Some(Value::Array(kw)) = it.get("keep_with") {
                for (j, r) in kw.iter().enumerate() {
                    if let Some(r) = r.as_str() {
                        if !ids.contains_key(r) {
                            errors.push(Issue::new(
                                format!("/items/{i}/keep_with/{j}"),
                                "unknown_ref",
                                format!("unknown item id '{r}'"),
                            ));
                        }
                    }
                }
            }
            if let Some(label) = it.get("label") {
                check_label(label, || format!("/items/{i}/label"), errors);
                if let Some(Value::Array(parts)) = label.get("parts") {
                    for (j, part) in parts.iter().enumerate() {
                        check_label(part, || format!("/items/{i}/label/parts/{j}"), errors);
                    }
                }
            }
            let anchor = get_path(it, "anchor", "type").and_then(|t| t.as_str());
            // area anchors must have a non-degenerate polygon
            if anchor == Some("area") {
                if let Some(Value::Array(poly)) = get_path(it, "anchor", "polygon") {
                    let pts: Vec<(f64, f64)> = poly
                        .iter()
                        .filter_map(|q| Some((q.get(0)?.as_f64()?, q.get(1)?.as_f64()?)))
                        .collect();
                    if pts.len() >= 3 && is_flat(&pts) {
                        errors.push(Issue::new(
                            format!("/items/{i}/anchor/polygon"),
                            "invalid_value",
                            "area polygon has zero area",
                        ));
                    }
                }
            }
            // line anchors must have a length
            if anchor == Some("line") {
                if let Some(Value::Array(line)) = get_path(it, "anchor", "points") {
                    let pts: Vec<(f64, f64)> = line
                        .iter()
                        .filter_map(|q| Some((q.get(0)?.as_f64()?, q.get(1)?.as_f64()?)))
                        .collect();
                    if pts.len() >= 2 && pts.len() == line.len() && pts.iter().all(|q| *q == pts[0])
                    {
                        errors.push(Issue::new(
                            format!("/items/{i}/anchor/points"),
                            "invalid_value",
                            "line has zero length",
                        ));
                    }
                }
            }
        }
    }
    ignored_in_parts(items.map_or(&[], |v| v), warnings);
    // expressions
    let check_expr = |ptr: String, v: Option<&Value>, errors: &mut Issues| {
        if let Some(Value::String(src)) = v {
            if let Err(e) = la_expr::parse(src) {
                errors.push(Issue::new(
                    ptr,
                    e.code,
                    format!("{} (at {})", e.message, e.offset),
                ));
            }
        }
    };
    if let Some(pr) = root.get("priority") {
        if let Some(Value::Array(tiers)) = pr.get("tiers") {
            for (i, t) in tiers.iter().enumerate() {
                check_expr(format!("/priority/tiers/{i}/where"), t.get("where"), errors);
            }
        }
        if let Some(Value::Array(terms)) = pr.get("terms") {
            for (i, t) in terms.iter().enumerate() {
                check_expr(format!("/priority/terms/{i}/expr"), t.get("expr"), errors);
            }
        }
        check_expr(
            "/priority/coverage/by".into(),
            pr.pointer("/coverage/by"),
            errors,
        );
    }
    // y_axis "up" needs a canvas height (explicit or from a background)
    if root.get("y_axis").and_then(|v| v.as_str()) == Some("up") && root.get("canvas").is_none() {
        let has_bg =
            p.pointer("/obstacles/raster").is_some() || p.pointer("/obstacles/svg").is_some();
        if !has_bg {
            errors.push(Issue::new(
                "/canvas",
                "required",
                "y_axis 'up' needs a canvas (or a background) to flip y",
            ));
        }
    }
    // unknown classes in avoid → warnings
    let given = source_classes(root);
    if let Some(av) = root.get("avoid").and_then(|a| a.as_object()) {
        for section in ["label", "leader"] {
            if let Some(Value::Object(m)) = av.get(section) {
                for k in m.keys() {
                    if k == "*"
                        || (section == "label" && k == "own_mark")
                        || k == "lower_items"
                        || RESERVED_CLASSES.contains(&k.as_str())
                        || given.contains(k.as_str())
                    {
                        continue;
                    }
                    warnings.push(unknown_class(section, k, &given));
                }
            }
        }
    }
    // degradation steps: name the steps instead of quoting the pattern
    const STEPS: [&str; 6] = [
        "alternatives",
        "wrap",
        "truncate",
        "distant",
        "boundary",
        "omit",
    ];
    for e in &mut errors.0 {
        let Some(i) = e.pointer.strip_prefix("/degrade/") else {
            continue;
        };
        if e.code != "pattern" || i.contains('/') {
            continue;
        }
        let Some(v) = p.pointer(&e.pointer) else {
            continue;
        };
        let step = v.as_str().unwrap_or("");
        e.message = if step.starts_with("shrink") {
            format!(
                "{}: shrink needs a factor f with 0 < f ≤ 1, e.g. \"shrink:0.85\"",
                short(v)
            )
        } else if step.starts_with("distant:") {
            format!(
                "{}: distant needs a factor f > 1, e.g. \"distant:2\"",
                short(v)
            )
        } else {
            let hint = suggest(step, STEPS.into_iter())
                .map(|s| format!(" (did you mean \"{s}\"?)"))
                .unwrap_or_default();
            format!(
                "unknown step {}{hint}: the steps are {}, shrink:f with 0 < f ≤ 1 and distant:f with f > 1",
                short(v),
                STEPS.join(", ")
            )
        };
    }
    // attributes that no item has → warnings (a term on one is 0 everywhere)
    let Some(items) = items.filter(|items| !items.is_empty()) else {
        return;
    };
    let attrs: BTreeSet<&str> = items
        .iter()
        .filter_map(|it| it.get("attrs")?.as_object())
        .flat_map(|attrs| attrs.keys().map(String::as_str))
        .collect();
    let mut check = |pointer: String, name: &str, effect: &str| {
        if attrs.contains(name) {
            return;
        }
        let near = suggest(name, attrs.iter().copied());
        let hint = near.map_or_else(String::new, |s| format!(" (did you mean '{s}'?)"));
        let message = format!("no item has '{name}' in its attrs{hint}: {effect} for every item");
        warnings.push(Issue::new(pointer, "unknown_attr", message));
    };
    let list = |key| p.pointer(key).and_then(|v| v.as_array());
    let mut exprs = Vec::new();
    for (i, t) in list("/priority/terms").into_iter().flatten().enumerate() {
        if let Some(name) = t.get("attr").and_then(|a| a.as_str()) {
            check(format!("/priority/terms/{i}/attr"), name, "the term is 0");
        }
        exprs.push((format!("/priority/terms/{i}/expr"), t.get("expr")));
    }
    for (i, t) in list("/priority/tiers").into_iter().flatten().enumerate() {
        exprs.push((format!("/priority/tiers/{i}/where"), t.get("where")));
    }
    let by = "/priority/coverage/by";
    exprs.push((by.into(), p.pointer(by)));
    for (pointer, expr) in exprs {
        let Some(Ok(e)) = expr.and_then(|e| e.as_str()).map(la_expr::parse) else {
            continue;
        };
        for name in e.attr_names() {
            check(pointer.clone(), name, "it is null");
        }
    }
}

/// The checks of a label or a part of one, whose pointer is `base`: a polygon has points, no
/// text is over the limit.
fn check_label(label: &Value, base: impl Fn() -> String, errors: &mut Issues) {
    if label.get("shape").and_then(|s| s.as_str()) == Some("polygon")
        && label.get("polygon").is_none()
    {
        errors.push(Issue::new(
            format!("{}/polygon", base()),
            "required",
            "shape 'polygon' needs 'polygon' points",
        ));
    }
    let mut check_text = |ptr: &dyn Fn() -> String, text: &Value| {
        // (a text has at least as many bytes)
        let long = text.as_str().filter(|s| s.len() > MAX_TEXT_LENGTH);
        let n = long.map_or(0, |s| s.chars().count());
        if n > MAX_TEXT_LENGTH {
            errors.push(Issue::new(
                ptr(),
                "limit",
                format!("the text has {n} characters (at most {MAX_TEXT_LENGTH})"),
            ));
        }
    };
    check_text(&|| format!("{}/text", base()), &label["text"]);
    let alternatives = label["alternatives"].as_array().into_iter().flatten();
    for (k, text) in alternatives.enumerate() {
        check_text(&|| format!("{}/alternatives/{k}", base()), text);
    }
}

/// Whether a polygon has no area to speak of in the box around it (spec §6.5), in whatever
/// units it is given.
fn is_flat(pts: &[(f64, f64)]) -> bool {
    let first = pts[0];
    let (mut lo, mut hi) = ((0.0, 0.0), (0.0, 0.0));
    let mut twice = 0.0;
    for k in 0..pts.len() {
        let at = |k: usize| (pts[k].0 - first.0, pts[k].1 - first.1);
        let (p, q) = (at(k), at((k + 1) % pts.len()));
        lo = (minf(lo.0, p.0), minf(lo.1, p.1));
        hi = (maxf(hi.0, p.0), maxf(hi.1, p.1));
        twice += p.0 * q.1 - q.0 * p.1;
    }
    twice == 0.0 || twice.abs() < 1e-12 * ((hi.0 - lo.0) * (hi.1 - lo.1))
}

/// One warning for each setting without effect in parts of composites (spec §5.1), at the
/// first part that has it. `null`, 0 and an empty list ask for nothing.
fn ignored_in_parts(items: &[Value], warnings: &mut Issues) {
    for key in ["wrap", "alternatives", "padding"] {
        let mut set = Vec::new();
        for (i, it) in items.iter().enumerate() {
            let parts = it["label"]["parts"].as_array().into_iter().flatten();
            for (j, part) in parts.enumerate() {
                let v = &part[key];
                let none = v.is_null()
                    || v.as_f64() == Some(0.0)
                    || v.as_array().is_some_and(Vec::is_empty);
                if !none {
                    set.push(format!("/items/{i}/label/parts/{j}/{key}"));
                }
            }
        }
        if let Some(first) = set.first() {
            warnings.push(Issue::new(
                first,
                "ignored",
                format!(
                    "{key} has no effect in a part of a composite label ({} part{})",
                    set.len(),
                    if set.len() == 1 { "" } else { "s" }
                ),
            ));
        }
    }
}

/// The warning for `k` in a map of `avoid`, a class that is none of the sources' (`given`).
pub(crate) fn unknown_class(section: &str, k: &str, given: &BTreeSet<String>) -> Issue {
    let given = given.iter().map(|c| &**c);
    let known = RESERVED_CLASSES.into_iter().chain(given.clone());
    let hint = match suggest(k, known.filter(|&c| c != k)) {
        Some(s) => format!(" (did you mean '{s}'?)"),
        None if given.len() == 0 => String::new(),
        None => {
            let more = if given.len() > 10 { ", …" } else { "" };
            let names: Vec<&str> = given.take(10).collect();
            format!(" (there are: {}{more})", names.join(", "))
        }
    };
    Issue::new(
        format!("/avoid/{section}/{}", ptr_token(k)),
        "unknown_class",
        format!("class '{k}' is not produced by any obstacle source{hint}"),
    )
}

/// The classes that the problem's obstacle sources can produce.
pub(crate) fn source_classes(root: &Map<String, Value>) -> BTreeSet<String> {
    let mut k: BTreeSet<String> = BTreeSet::new();
    let preset = root
        .get("preset")
        .and_then(|p| p.as_str())
        .unwrap_or("auto");
    if let Some(obs) = root.get("obstacles") {
        if let Some(Value::Array(layers)) = obs.get("vector") {
            for l in layers {
                if let Some(c) = l.get("class").and_then(|c| c.as_str()) {
                    k.insert(c.to_string());
                }
            }
        }
        let svgs: Vec<&Value> = match obs.get("svg") {
            Some(Value::Array(a)) => a.iter().collect(),
            Some(v @ Value::Object(_)) => vec![v],
            _ => vec![],
        };
        for s in svgs {
            k.insert("ink".into()); // (what no rule matches)
            match s.get("classes") {
                Some(Value::Array(rules)) => {
                    for r in rules {
                        if let Some(c) = r.get("class").and_then(|c| c.as_str()) {
                            k.insert(c.to_string());
                        }
                    }
                }
                _ => {
                    for (name, json) in PRESETS {
                        if *name == preset {
                            if let Ok(v) = serde_json::from_str::<Value>(json) {
                                for r in v["svg_classes"].as_array().into_iter().flatten() {
                                    if let Some(c) = r.get("class").and_then(|c| c.as_str()) {
                                        k.insert(c.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let rasters: Vec<&Value> = match obs.get("raster") {
            Some(Value::Array(a)) => a.iter().collect(),
            Some(v @ Value::Object(_)) => vec![v],
            _ => vec![],
        };
        for r in rasters {
            let text = |key: &str| r.get(key).and_then(|v| v.as_str());
            if text("mode") != Some("classmap") {
                k.insert(text("class").unwrap_or("ink").to_string());
                continue;
            }
            if text("unmatched") != Some("ignore") {
                k.insert("ink".into());
            }
            let map = r.get("classmap").and_then(|m| m.as_object());
            for c in map.into_iter().flat_map(|m| m.values()) {
                k.extend(c.as_str().map(str::to_string));
            }
        }
    }
    k.remove("ignore");
    k
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn codes(r: &Report) -> Vec<(String, String)> {
        r.errors
            .iter()
            .map(|e| (e.pointer.clone(), e.code.clone()))
            .collect()
    }

    #[test]
    fn minimal_problem_is_valid() {
        let r = validate(
            &json!({"items": [{"anchor": {"type": "point", "x": 1, "y": 2}, "label": {"type": "text", "text": "A"}}]}),
        );
        assert!(r.valid, "{:?}", r.errors);
    }

    #[test]
    fn a_report_lists_a_limited_number_of_issues() {
        let r = validate(&json!({"items": vec![0; 1000]}));
        assert!(r.errors.len() == 1000 && r.errors.iter().all(|e| e.code == "type"));
        let r = validate(&json!({"items": vec![0; 5000], "colour": 1}));
        assert_eq!(r.errors.len(), 1001);
        assert_eq!(codes(&r)[1000], ("".to_string(), "limit".to_string()));
        assert!(codes(&r).contains(&("/items/999".to_string(), "type".to_string())));
        let weights: Map<String, Value> = (0..2000).map(|i| (format!("c{i}"), json!(1))).collect();
        let r = validate(&json!({"items": [], "avoid": {"label": weights}}));
        assert!(r.valid && r.warnings.len() == 1001 && r.warnings[1000].code == "limit");
    }

    #[test]
    fn unknown_properties_suggest_close_names() {
        let r = validate(&json!({"items": [], "priorty": {}, "fontsize": 10,
            "canvas": {"widht": 8, "height": 6}, "defaults": {"font": {"lineHeight": 1.4}}}));
        let msgs: Vec<_> = r.errors.iter().map(|e| e.message.as_str()).collect();
        assert!(msgs.contains(&"unknown property 'priorty' (did you mean 'priority'?)"));
        assert!(msgs.contains(&"unknown property 'widht' (did you mean 'width'?)"));
        assert!(msgs.contains(&"unknown property 'lineHeight' (did you mean 'line_height'?)"));
        assert!(msgs.contains(&"unknown property 'fontsize'"));
        assert_eq!(
            suggest("marx", ["mark", "margin"].into_iter()),
            Some("mark")
        );
        assert_eq!(edit_distance(&['a', 'b', 'c'], &['b', 'a', 'c']), 1);
        // enum values and the alternatives' types; degradation steps
        let r = validate(&json!({"items": [], "avoid": {"label": {"lines": "Hard"}},
            "leaders": {"style": "strait"}, "degrade": ["omitt", "shrink:2", "distant:1", "distant:1.5"]}));
        let msgs: Vec<_> = r.errors.iter().map(|e| e.message.as_str()).collect();
        assert!(msgs.contains(
            &"must be one of \"hard\", \"ignore\", or a number (did you mean \"hard\"?)"
        ));
        assert!(msgs
            .iter()
            .any(|m| m.ends_with("(did you mean \"straight\"?)")));
        assert!(msgs
            .iter()
            .any(|m| m.starts_with("unknown step \"omitt\" (did you mean \"omit\"?)")));
        assert!(msgs.contains(
            &"\"shrink:2\": shrink needs a factor f with 0 < f ≤ 1, e.g. \"shrink:0.85\""
        ));
        assert!(msgs.contains(&"\"distant:1\": distant needs a factor f > 1, e.g. \"distant:2\""));
        assert!(!r.errors.iter().any(|e| e.pointer == "/degrade/3"));
    }

    #[test]
    fn structural_errors_have_pointers() {
        let r = validate(&json!({
            "canvas": {"width": -1, "height": 10},
            "items": [
                {"id": "a", "anchor": {"type": "point", "x": 1}, "label": {"type": "text", "text": "A"}},
                {"id": "a", "anchor": {"type": "point", "x": 1, "y": 2, "mark": {"shape": "circle", "r": 2, "w": 1}}, "label": {"type": "text", "text": "B", "padding": "3qq"}},
                {"anchor": {"type": "line"}, "label": {"type": "icon", "width": 4}}
            ],
            "avoid": {"label": {"outlierz": "hard"}},
            "frobnicate": 1
        }));
        let c = codes(&r);
        assert!(
            c.contains(&("/canvas/width".into(), "range".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/0/anchor/y".into(), "required".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/1/id".into(), "duplicate_id".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/1/anchor/mark/w".into(), "unknown_property".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/1/label/padding".into(), "unit".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/2/anchor/points".into(), "required".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/items/2/label/height".into(), "required".into())),
            "{c:?}"
        );
        assert!(
            c.contains(&("/frobnicate".into(), "unknown_property".into())),
            "{c:?}"
        );
        assert_eq!(r.warnings[0].code, "unknown_class");
    }

    #[test]
    fn texts_have_a_length_limit() {
        let problem = |n: usize| {
            let anchor = json!({"type": "point", "x": 1, "y": 2});
            let long = "\u{1f600}".repeat(n);
            json!({"items": [
                {"anchor": anchor, "label": {"type": "text", "text": "A", "alternatives": ["B", long]}},
                {"anchor": anchor, "label": {"type": "composite", "parts": [{"type": "text", "text": long}]}}
            ]})
        };
        assert!(validate(&problem(10_000)).valid);
        let r = validate(&problem(10_001));
        let limit = |pointer: &str| (pointer.to_string(), "limit".to_string());
        assert_eq!(
            codes(&r),
            [
                limit("/items/0/label/alternatives/1"),
                limit("/items/1/label/parts/0/text")
            ]
        );
        assert_eq!(
            r.errors[0].message,
            "the text has 10001 characters (at most 10000)"
        );
    }

    #[test]
    fn settings_without_effect_in_parts_warn_once() {
        let composite = |part: Value| {
            json!({"anchor": {"type": "point", "x": 1, "y": 2}, "label": {"type": "composite",
                "padding": 2, "parts": [{"type": "text", "text": "A"}, part]}})
        };
        let r = validate(
            &json!({"defaults": {"wrap": {"max_width": 9}, "padding": 1}, "items": [
                composite(json!({"type": "text", "text": "B", "wrap": null, "alternatives": [], "padding": 0})),
                composite(json!({"type": "text", "text": "B", "wrap": {"max_lines": 2}, "alternatives": ["b"]})),
                composite(json!({"type": "icon", "width": 9, "height": 9, "padding": "1em"})),
                composite(json!({"type": "text", "text": "B", "padding": 1})),
            ]}),
        );
        assert!(r.valid, "{:?}", r.errors);
        let warnings: Vec<_> = r
            .warnings
            .iter()
            .map(|w| (w.pointer.as_str(), w.code.as_str(), w.message.as_str()))
            .collect();
        assert_eq!(
            warnings,
            [
                (
                    "/items/1/label/parts/1/alternatives",
                    "ignored",
                    "alternatives has no effect in a part of a composite label (1 part)"
                ),
                (
                    "/items/1/label/parts/1/wrap",
                    "ignored",
                    "wrap has no effect in a part of a composite label (1 part)"
                ),
                (
                    "/items/2/label/parts/1/padding",
                    "ignored",
                    "padding has no effect in a part of a composite label (2 parts)"
                ),
            ]
        );
    }

    #[test]
    fn exclusive_alternatives() {
        let r = validate(&json!({
            "items": [],
            "obstacles": {"svg": {"source": "<svg/>", "path": "x.svg"}}
        }));
        assert_eq!(
            codes(&r),
            vec![("/obstacles/svg".to_string(), "exclusive".to_string())]
        );
    }

    #[test]
    fn parse_errors() {
        let r = validate_str("{\"items\": [");
        assert_eq!(r.errors[0].code, "parse");
    }
}
