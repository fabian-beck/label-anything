//! Line-break opportunities (spec §5.3).

use crate::unicode::{is_break_space, is_cjk, is_hangul, is_mark, is_trimmed, SOFT_HYPHEN};

/// CJK code points that begin no line: closing brackets, stops, small kana, marks that
/// repeat or lengthen what is before them, and the signs after a number.
const NOT_FIRST: &str =
    "、。，．：；！？）］｝｠」』】〕〉》〗〙〛〞〟・゠〜～ー々〻ゝゞヽヾ゛゜％￠\
    ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ\
    ｡｣､･ｰﾞﾟｧｨｩｪｫｬｭｮｯ";

/// CJK code points that end no line: opening brackets and the signs before a number.
const NOT_LAST: &str = "（［｛｟「『【〔〈《〖〘〚〝｢＄￡￥￦";

/// Indices `k` (in code points) such that a line may end after code point `k`, ascending,
/// `0 <= k < n - 1` (the end of the text is not listed).
///
/// A line may end between `a = text[k]` and `b = text[k + 1]`:
///
/// * never if `b` is a combining mark or a word joiner (U+2060, U+FEFF);
/// * after white space (the zero width space U+200B included) other than the no-break
///   spaces U+00A0, U+2007, U+202F;
/// * after the first of the soft hyphens (U+00AD) that follow something other than white
///   space;
/// * after `/ \ . _ - , ; : |`, except between two colons (`::` breaks after the second)
///   and after `.` or `,` between two ASCII digits;
/// * between a Lowercase and an Uppercase code point (camelCase);
/// * after `a` if `a` and `b` are Uppercase and `text[k + 2]` is Lowercase (`XMLHttp` →
///   `XML|Http`);
/// * between two CJK code points (U+2E80–9FFF, U+AC00–D7AF, U+F900–FAFF, U+FF00–FFEF,
///   U+20000–2FFFF), but not after an opening bracket, nor before a closing one, a stop, a
///   small kana or a mark that belongs to what is before it (`、。」っー々` …), and between
///   two Hangul syllables only in a text of one word.
pub fn break_opportunities(text: &str) -> Vec<usize> {
    breaks_of(&text.chars().collect::<Vec<_>>())
}

/// [`break_opportunities`] of a text given as code points.
pub(crate) fn breaks_of(cps: &[char]) -> Vec<usize> {
    let mut out = Vec::new();
    let words = cps.split(|&c| is_break_space(c)).filter(|w| !w.is_empty());
    let one_word = words.take(2).count() < 2;
    for k in 0..cps.len().saturating_sub(1) {
        let (a, b) = (cps[k], cps[k + 1]);
        if is_mark(b) || matches!(b, '\u{2060}' | '\u{FEFF}') {
            continue;
        }
        let breaks = if is_break_space(a) {
            true
        } else if a == SOFT_HYPHEN {
            k > 0 && !is_trimmed(cps[k - 1])
        } else if matches!(a, '/' | '\\' | '.' | '_' | '-' | ',' | ';' | ':' | '|') {
            let colons = a == ':' && b == ':';
            let number = matches!(a, '.' | ',')
                && k > 0
                && cps[k - 1].is_ascii_digit()
                && b.is_ascii_digit();
            !colons && !number
        } else {
            (a.is_lowercase() && b.is_uppercase())
                || (a.is_uppercase()
                    && b.is_uppercase()
                    && cps.get(k + 2).is_some_and(|c| c.is_lowercase()))
                || (is_cjk(a)
                    && is_cjk(b)
                    && (one_word || !is_hangul(a) || !is_hangul(b))
                    && !NOT_LAST.contains(a)
                    && !NOT_FIRST.contains(b))
        };
        if breaks {
            out.push(k);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::break_opportunities as breaks;

    #[test]
    fn spaces_and_punctuation() {
        assert_eq!(breaks("a b"), [1]);
        assert_eq!(breaks("a  b"), [1, 2]);
        assert_eq!(breaks("org.example.Foo"), [3, 11]);
        assert_eq!(breaks("a/b\\c_d-e,f;g:h|i"), [1, 3, 5, 7, 9, 11, 13, 15]);
        assert_eq!(breaks("10\u{A0}km"), Vec::<usize>::new());
        assert_eq!(breaks("end."), Vec::<usize>::new());
    }

    #[test]
    fn colons_and_numbers() {
        assert_eq!(breaks("std::vec"), [4]);
        assert_eq!(breaks("a:::b"), [3]);
        assert_eq!(breaks("3.14 and 1,000"), [4, 8]);
        assert_eq!(breaks("v1.x"), [2]);
        assert_eq!(breaks("x.5"), [1]);
    }

    #[test]
    fn camel_case_and_acronyms() {
        assert_eq!(breaks("camelCase"), [4]);
        assert_eq!(breaks("XMLHttpRequest"), [2, 6]);
        assert_eq!(breaks("ABC"), Vec::<usize>::new());
        assert_eq!(breaks("getHTTP"), [2]);
        assert_eq!(breaks("ΑθήναΚαι"), [4]);
    }

    #[test]
    fn cjk_and_marks() {
        assert_eq!(breaks("中文字"), [0, 1]);
        assert_eq!(breaks("a中"), Vec::<usize>::new());
        assert_eq!(breaks("a \u{301}b"), Vec::<usize>::new());
        assert_eq!(breaks("e\u{301}-x"), [2]);
        // brackets, stops, small kana and the long vowel stay with their words
        assert_eq!(breaks("京都、「東京」。"), [0, 2, 4]);
        assert_eq!(breaks("ローマっ子々"), [1, 3]);
        assert_eq!(breaks("ブルキナ・ファソ"), [0, 1, 2, 4, 6]);
        assert_eq!(breaks("남아프리카 공화국"), [5]);
        assert_eq!(breaks(" 공화국 "), [0, 1, 2]);
        assert_eq!(breaks("１００％￥５"), [0, 1, 3]);
    }

    #[test]
    fn invisible_opportunities() {
        assert_eq!(breaks("Donau\u{AD}dampf\u{200B}schiff"), [5, 11]);
        assert_eq!(breaks("\u{AD}a\u{AD}\u{AD}b \u{AD}c\u{AD}"), [2, 5]);
        assert_eq!(breaks("a/\u{2060}b -\u{FEFF}c"), [4]);
    }
}
