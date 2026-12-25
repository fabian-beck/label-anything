//! `transform` lists, `viewBox` and `preserveAspectRatio`. Mirrors `transform.ts`.

use crate::geom::Affine;
use crate::num::{parse_length, parse_unit, scan_number, skip_comma_wsp, skip_wsp, Length, Unit};

/// Font size and viewport size, to which the lengths of a CSS value refer.
#[derive(Clone, Copy)]
pub(crate) struct Refs {
    pub fs: f64,
    pub vw: f64,
    pub vh: f64,
}

/// Parses a transform list: the attribute, whose numbers have no units, or with `css` the
/// value of the property. An invalid list yields `None` (it is ignored).
pub(crate) fn parse_transform(s: &str, css: Option<Refs>) -> Option<Affine> {
    if css.is_some() && matches!(s, "none" | "initial" | "unset") {
        return Some(Affine::IDENTITY);
    }
    let b = s.as_bytes();
    let mut m = Affine::IDENTITY;
    let mut i = skip_wsp(b, 0);
    while i < b.len() {
        let ns = i;
        while i < b.len() && b[i].is_ascii_alphabetic() {
            i += 1;
        }
        let name = &s[ns..i];
        i = skip_wsp(b, i);
        if i >= b.len() || b[i] != b'(' {
            return None;
        }
        i = skip_wsp(b, i + 1);
        let mut args = [0.0f64; 6];
        let mut n = 0;
        while i < b.len() && b[i] != b')' {
            let (v, mut j) = scan_number(b, i)?;
            if n == 6 {
                return None;
            }
            let us = j;
            while j < b.len() && (b[j].is_ascii_alphabetic() || b[j] == b'%') {
                j += 1;
            }
            args[n] = match (css, &s[us..j]) {
                (Some(c), unit) if name.starts_with("translate") => {
                    let across = n == 0 && name != "translateY";
                    css_length(v, unit)?.resolve(c.fs, if across { c.vw } else { c.vh })
                }
                (Some(_), unit) if name.starts_with("rotate") || name.starts_with("skew") => {
                    match unit.to_ascii_lowercase().as_str() {
                        "deg" => v,
                        "grad" => v * 0.9,
                        "rad" => v * 57.29577951308232,
                        "turn" => v * 360.0,
                        "" if v == 0.0 => v,
                        _ => return None,
                    }
                }
                (_, "") => v,
                _ => return None,
            };
            n += 1;
            i = skip_comma_wsp(b, j);
        }
        if i >= b.len() {
            return None;
        }
        i += 1; // ')'
        let t = match (name, n) {
            ("matrix", 6) => Affine::new(args[0], args[1], args[2], args[3], args[4], args[5]),
            ("translate", 1) => Affine::translate(args[0], 0.0),
            ("translate", 2) => Affine::translate(args[0], args[1]),
            ("scale", 1) => Affine::scale(args[0], args[0]),
            ("scale", 2) => Affine::scale(args[0], args[1]),
            ("rotate", 1) => Affine::rotate(args[0]),
            ("rotate", 3) if css.is_none() => Affine::translate(args[1], args[2])
                .mul(&Affine::rotate(args[0]))
                .mul(&Affine::translate(-args[1], -args[2])),
            ("skewX", 1) => Affine::skew_x(args[0]),
            ("skewY", 1) => Affine::skew_y(args[0]),
            ("translateX", 1) if css.is_some() => Affine::translate(args[0], 0.0),
            ("translateY", 1) if css.is_some() => Affine::translate(0.0, args[0]),
            ("scaleX", 1) if css.is_some() => Affine::scale(args[0], 1.0),
            ("scaleY", 1) if css.is_some() => Affine::scale(1.0, args[0]),
            _ => return None,
        };
        m = m.mul(&t);
        i = skip_comma_wsp(b, i);
    }
    Some(m)
}

/// A length with a unit, which CSS only omits for 0.
pub(crate) fn css_length(v: f64, unit: &str) -> Option<Length> {
    let unit = parse_unit(unit).filter(|u| *u != Unit::None || v == 0.0)?;
    Some(Length { v, unit })
}

/// `transform-origin`: one or two of `left`, `center`, `right`, `top`, `bottom` and lengths
/// (a third value, for depth, is ignored). Lengths without a unit are those of the attribute.
pub(crate) fn parse_origin(s: &str, c: Refs) -> Option<[f64; 2]> {
    let mut words = s.split_ascii_whitespace();
    let first = words.next()?;
    let second = words.next().unwrap_or("center");
    let swap = matches!(first, "top" | "bottom") || matches!(second, "left" | "right");
    let (x, y) = if swap {
        (second, first)
    } else {
        (first, second)
    };
    let at = |word: &str, low: &str, high: &str, size: f64| match word {
        "center" => Some(size / 2.0),
        w if w == low => Some(0.0),
        w if w == high => Some(size),
        w => Some(parse_length(w)?.resolve(c.fs, size)),
    };
    Some([at(x, "left", "right", c.vw)?, at(y, "top", "bottom", c.vh)?])
}

/// `viewBox="min-x min-y width height"`; `None` if invalid or width/height ≤ 0.
pub(crate) fn parse_view_box(s: &str) -> Option<[f64; 4]> {
    let b = s.as_bytes();
    let mut v = [0.0f64; 4];
    let mut i = skip_wsp(b, 0);
    for (k, slot) in v.iter_mut().enumerate() {
        let (x, j) = scan_number(b, i)?;
        *slot = x;
        i = if k < 3 {
            skip_comma_wsp(b, j)
        } else {
            skip_wsp(b, j)
        };
    }
    if i != b.len() || v[2] <= 0.0 || v[3] <= 0.0 {
        return None;
    }
    Some(v)
}

/// `preserveAspectRatio`: alignment (`None` = `none`) as fractions (0, 0.5, 1) and `slice`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct AspectRatio {
    pub align: Option<(f64, f64)>,
    pub slice: bool,
}

impl AspectRatio {
    pub(crate) const DEFAULT: AspectRatio = AspectRatio {
        align: Some((0.5, 0.5)),
        slice: false,
    };
}

pub(crate) fn parse_aspect_ratio(s: &str) -> AspectRatio {
    let mut it = s.split_ascii_whitespace();
    let mut tok = it.next();
    if tok == Some("defer") {
        tok = it.next();
    }
    let align = match tok {
        Some("none") => None,
        Some(t) if t.len() == 8 && t.is_ascii() => {
            let fx = match &t[0..4] {
                "xMin" => 0.0,
                "xMid" => 0.5,
                "xMax" => 1.0,
                _ => return AspectRatio::DEFAULT,
            };
            let fy = match &t[4..8] {
                "YMin" => 0.0,
                "YMid" => 0.5,
                "YMax" => 1.0,
                _ => return AspectRatio::DEFAULT,
            };
            Some((fx, fy))
        }
        _ => return AspectRatio::DEFAULT,
    };
    let slice = match it.next() {
        None | Some("meet") => false,
        Some("slice") => true,
        Some(_) => return AspectRatio::DEFAULT,
    };
    if it.next().is_some() {
        return AspectRatio::DEFAULT;
    }
    AspectRatio { align, slice }
}

/// The transform mapping `view_box` into the viewport `(0, 0, w, h)`.
pub(crate) fn view_box_transform(
    view_box: Option<[f64; 4]>,
    par: AspectRatio,
    w: f64,
    h: f64,
) -> Affine {
    let Some([vx, vy, vw, vh]) = view_box else {
        return Affine::IDENTITY;
    };
    let mut sx = w / vw;
    let mut sy = h / vh;
    let (fx, fy) = match par.align {
        None => (0.0, 0.0),
        Some(f) => {
            let s = if par.slice { sx.max(sy) } else { sx.min(sy) };
            sx = s;
            sy = s;
            f
        }
    };
    let tx = -vx * sx + (w - vw * sx) * fx;
    let ty = -vy * sy + (h - vh * sy) * fy;
    Affine::new(sx, 0.0, 0.0, sy, tx, ty)
}
