//! Lengths with units (spec §2.1): numbers are px; strings `<n>px`, `<n>pt`, `<n>em`.

use serde_json::Value;

/// A whole number ≥ 0. The schema's `integer` includes numbers written as floats (`3.0`,
/// as Python and JavaScript hosts write them), which `Value::as_u64` does not.
pub fn uint(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| {
        v.as_f64()
            .filter(|f| f.fract() == 0.0 && *f >= 0.0)
            .map(|f| f as u64)
    })
}

/// A whole number (see [`uint`]).
pub fn int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| {
        v.as_f64()
            .filter(|f| f.fract() == 0.0 && *f >= i64::MIN as f64 && *f < i64::MAX as f64)
            .map(|f| f as i64)
    })
}

/// A length before resolution against a font size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Length {
    Px(f64),
    Em(f64),
}

impl Length {
    /// Parse a JSON value (number or unit string). Returns `None` for invalid input.
    pub fn from_value(v: &Value) -> Option<Length> {
        match v {
            Value::Number(n) => n.as_f64().map(Length::Px),
            Value::String(s) => Length::parse(s),
            _ => None,
        }
    }

    /// Parse `"12px"`, `"9pt"`, `"0.3em"`.
    pub fn parse(s: &str) -> Option<Length> {
        let s = s.trim();
        let unit = ["px", "pt", "em"].into_iter().find(|u| s.ends_with(u))?;
        let num = &s[..s.len() - unit.len()];
        if num.is_empty() || num.contains(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-')) {
            return None;
        }
        let x: f64 = num.parse().ok()?;
        if !x.is_finite() {
            return None;
        }
        Some(match unit {
            "px" => Length::Px(x),
            "pt" => Length::Px(x * 4.0 / 3.0),
            _ => Length::Em(x),
        })
    }

    /// Resolve to pixels for a label with font size `em` (px).
    #[inline]
    pub fn px(&self, em: f64) -> f64 {
        match self {
            Length::Px(v) => *v,
            Length::Em(v) => v * em,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_numbers() {
        use serde_json::json;
        assert_eq!(uint(&json!(3)), Some(3));
        assert_eq!(uint(&json!(3.0)), Some(3));
        assert_eq!(uint(&json!(-0.0)), Some(0));
        for v in [json!(3.5), json!(-1), json!(-1.0), json!("3"), json!(null)] {
            assert_eq!(uint(&v), None, "{v}");
        }
        assert_eq!(int(&json!(-2)), Some(-2));
        assert_eq!(int(&json!(-2.0)), Some(-2));
        for v in [json!(0.5), json!(1e300), json!(true)] {
            assert_eq!(int(&v), None, "{v}");
        }
    }

    #[test]
    fn parses_units() {
        assert_eq!(Length::parse("12px"), Some(Length::Px(12.0)));
        assert_eq!(Length::parse("9pt"), Some(Length::Px(12.0)));
        assert_eq!(Length::parse("0.5em").unwrap().px(12.0), 6.0);
        assert_eq!(Length::parse(".5em").unwrap().px(10.0), 5.0);
        assert_eq!(Length::parse("3 px"), None);
        assert_eq!(Length::parse("3"), None);
        assert_eq!(
            Length::from_value(&serde_json::json!(4)),
            Some(Length::Px(4.0))
        );
    }
}
