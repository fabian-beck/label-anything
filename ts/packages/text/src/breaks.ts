import {
  codePoints,
  isBreakSpace,
  isCjk,
  isHangul,
  isLower,
  isMark,
  isSoftHyphen,
  isTrimmed,
  isUpper,
} from "./unicode.js";

const isDigit = (cp: number | undefined): boolean => cp !== undefined && cp >= 0x30 && cp <= 0x39;

/** Code points after which a line may end when they are followed by something other than a mark. */
const BREAK_AFTER = new Set([..."/\\._-,;:|"].map((c) => c.charCodeAt(0)));

/**
 * CJK code points that begin no line: closing brackets, stops, small kana, marks that repeat
 * or lengthen what is before them, and the signs after a number.
 */
const NOT_FIRST = new Set(
  codePoints(
    "、。，．：；！？）］｝｠」』】〕〉》〗〙〛〞〟・゠〜～ー々〻ゝゞヽヾ゛゜％￠" +
      "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ" +
      "｡｣､･ｰﾞﾟｧｨｩｪｫｬｭｮｯ",
  ),
);

/** CJK code points that end no line: opening brackets and the signs before a number. */
const NOT_LAST = new Set(codePoints("（［｛｟「『【〔〈《〖〘〚〝｢＄￡￥￦"));

/** {@link breakOpportunities} of a text given as code points. */
export function breaksOf(cps: readonly number[]): number[] {
  const out: number[] = [];
  const starts = cps.filter((cp, k) => !isBreakSpace(cp) && (k === 0 || isBreakSpace(cps[k - 1])));
  const oneWord = starts.length < 2;
  for (let k = 0; k + 1 < cps.length; k++) {
    const a = cps[k];
    const b = cps[k + 1];
    if (isMark(b) || b === 0x2060 || b === 0xfeff) continue;
    let breaks: boolean;
    if (isBreakSpace(a)) {
      breaks = true;
    } else if (isSoftHyphen(a)) {
      breaks = k > 0 && !isTrimmed(cps[k - 1]);
    } else if (BREAK_AFTER.has(a)) {
      const colons = a === 0x3a && b === 0x3a;
      const number = (a === 0x2e || a === 0x2c) && isDigit(cps[k - 1]) && isDigit(b);
      breaks = !colons && !number;
    } else {
      const next = cps[k + 2];
      breaks =
        (isLower(a) && isUpper(b)) ||
        (isUpper(a) && isUpper(b) && next !== undefined && isLower(next)) ||
        (isCjk(a) &&
          isCjk(b) &&
          (oneWord || !isHangul(a) || !isHangul(b)) &&
          !NOT_LAST.has(a) &&
          !NOT_FIRST.has(b));
    }
    if (breaks) out.push(k);
  }
  return out;
}

/**
 * Indices `k` (in code points) such that a line may end after code point `k`, ascending,
 * `0 <= k < n - 1` (the end of the text is not listed).
 *
 * A line may end between `a = text[k]` and `b = text[k + 1]`: never if `b` is a combining
 * mark or a word joiner (U+2060, U+FEFF); after white space (the zero width space U+200B
 * included) other than the no-break spaces U+00A0, U+2007, U+202F; after the first of the
 * soft hyphens (U+00AD) that follow something other than white space; after
 * `/ \ . _ - , ; : |`, except between two colons (`::` breaks after the second) and after
 * `.` or `,` between two ASCII digits; between a Lowercase and an Uppercase code point
 * (camelCase); after `a` if `a` and `b` are Uppercase and `text[k + 2]` is Lowercase
 * (`XMLHttp` → `XML|Http`); between two CJK code points (U+2E80–9FFF, U+AC00–D7AF,
 * U+F900–FAFF, U+FF00–FFEF, U+20000–2FFFF), but not after an opening bracket, nor before a
 * closing one, a stop, a small kana or a mark that belongs to what is before it
 * (`、。」っー々` …), and between two Hangul syllables only in a text of one word.
 */
export function breakOpportunities(text: string): number[] {
  return breaksOf(codePoints(text));
}
