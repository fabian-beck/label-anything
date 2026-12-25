/** Draws a result as SVG: one `<path>` per leader and one `<text>` per label. */
import type { LabelResult } from "@label-anything/core";
import type { Kinds } from "./check.js";
import { cssFamilies, cssFont, namedFamily, type CssFont } from "./measure.js";
import { moved, type Anchors } from "./stable.js";
import { SVG_NS } from "./svg.js";

export type Placement = LabelResult["placements"][number];
type Leader = NonNullable<Placement["leader"]>;
type TextInfo = NonNullable<Placement["text"]>;
type Box = NonNullable<Placement["box"]>;

export interface RenderOptions {
  /** The font the labels were measured with. A label is drawn in the family, size and weight that the result gives it. */
  font: CssFont;
  /** CSS class prefix (default `la`): `la-leaders`, `la-leader`, `la-stub`, `la-texts`, `la-item`, `la-label`. */
  className?: string;
  /** Text colour (default `currentColor`). */
  fill?: string;
  /** Halo colour drawn under the text (e.g. `white` on maps); `false`/undefined: none. */
  halo?: string | false;
  /** Halo width in px (default 3). */
  haloWidth?: number;
  /** Leader colour (default `currentColor`) and width (default 1). */
  leaderStroke?: string;
  leaderWidth?: number;
  /** Draws icon/box parts of composite labels (default: nothing), called when `decorate` is. */
  renderPart?: (part: NonNullable<Placement["parts"]>[number], placement: Placement, parent: SVGGElement) => void;
  /**
   * Called for each new label element, e.g. to add event handlers or titles. Where labels are
   * drawn again and again (maps, animations), a label keeps its element, with what was added,
   * while its text, font and size stay the same and it sits on the same side of its item. To
   * style it later, find it by its `data-id`.
   */
  decorate?: (text: SVGTextElement, placement: Placement) => void;
  /** Opacity per label id, e.g. of labels fading in or out (`LabelMotion`); absent: 1. */
  opacity?: ReadonlyMap<string, number>;
  /** Opacity of the leaders per label id (absent: the label's). */
  leaderOpacity?: ReadonlyMap<string, number>;
}

/** Of the helpers that draw labels: their options on the look of them. */
export const LOOK: Kinds<Omit<RenderOptions, "font">> = {
  className: ["string"],
  fill: ["string"],
  halo: ["string", false],
  haloWidth: ["number"],
  leaderStroke: ["string"],
  leaderWidth: ["number"],
  renderPart: ["function"],
  decorate: ["function"],
  opacity: ["object"],
  leaderOpacity: ["object"],
};

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** Gives an element a style, which wins over the rules of the page (those with `!important` aside). */
function styled<E extends SVGElement>(e: E, css: string): E {
  if (e.style) e.style.cssText = css;
  return e;
}

/** The leaders of a placement: `leaders` (a label with several), else its one `leader`, else none. */
export const leadersOf = (p: Placement): Leader[] => p.leaders ?? (p.leader ? [p.leader] : []);

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** SVG path data of a leader (polyline, quadratic curve, plus the underline if any). */
export function leaderPath(leader: Leader): string {
  let d: string;
  if (leader.curve && leader.curve.length === 3) {
    const [s, c, e] = leader.curve as [number, number][];
    d = `M${r2(s![0])},${r2(s![1])}Q${r2(c![0])},${r2(c![1])} ${r2(e![0])},${r2(e![1])}`;
  } else {
    d = leader.points.map((p, i) => `${i ? "L" : "M"}${r2(p[0])},${r2(p[1])}`).join("");
  }
  if (leader.underline && leader.underline.length >= 2) {
    d += leader.underline.map((p, i) => `${i ? "L" : "M"}${r2(p[0])},${r2(p[1])}`).join("");
  }
  return d;
}

/** Where line `i` of a text layout starts, relative to its box. */
export function lineStart(t: TextInfo, i: number): number {
  return t.x_offsets[i] ?? t.x_offset;
}

/** What, besides the font, moves the letters of a text: as the labels were measured and laid out. */
const TEXT_STYLE =
  "letter-spacing:0;word-spacing:0;text-transform:none;text-anchor:start;dominant-baseline:alphabetic;direction:ltr;writing-mode:horizontal-tb";
/** Declarations of a style that no rule of a page wins over, not even one with `!important`. */
export const firm = (css: string): string => css.replace(/;|$/g, " !important;");
/** Every line starts at the left of its box, but its letters decide the reading order (Hebrew, Arabic). */
const READING_ORDER = { "unicode-bidi": "plaintext" };
/** A text that reads from right to left: its first letter is of such a script. */
const FROM_RIGHT = /^[^\p{L}]*[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/**
 * The lines of a label, all in the reading order of its first letter, as those of a paragraph: a
 * line that would have the other one for itself (the years below an Arabic name) starts with a
 * mark, which has no width.
 */
export function readingLines(lines: readonly string[]): string[] {
  const right = FROM_RIGHT.test(lines.join(" "));
  return lines.map((line) => (FROM_RIGHT.test(line) === right ? line : (right ? "\u200F" : "\u200E") + line));
}
/** Two lines without a space between them: a word broken after its hyphen or slash, Chinese or Japanese. */
const ONE_WORD = /\S[-/\\_|]\n|[\u2E80-\u9FFF]\n[\u2E80-\u9FFF]/;

function textElement(doc: Document, box: Box, t: TextInfo, o: RenderOptions, cls: string): SVGTextElement {
  const x = box.x + lineStart(t, 0);
  const attrs: Record<string, string | number> = { class: `${cls}-label`, x: r2(x), y: r2(box.y + (t.baseline_offsets[0] ?? 0)), ...READING_ORDER };
  const font = {
    family: namedFamily(t.font_family) ?? o.font.family,
    size: r2(t.font_size),
    weight: t.font_weight,
    italic: t.font_style === "italic",
  };
  if (font.family !== o.font.family) attrs["font-family"] = cssFamilies(font.family);
  if (font.size !== o.font.size) attrs["font-size"] = font.size;
  if (font.weight !== o.font.weight) attrs["font-weight"] = font.weight;
  if (font.italic !== o.font.italic) attrs["font-style"] = font.italic ? "italic" : "normal";
  // A rule of the page (`.chart text { … }`, `* { … }`) wins over the attributes and over what a
  // line inherits, but not over the style. Set by the attribute `style`, a content security policy
  // could forbid it.
  const style = firm(`font:${cssFont(font)};${TEXT_STYLE}`);
  const text = styled(el(doc, "text", attrs), style);
  if (t.lines.length === 1) {
    text.textContent = t.lines[0] ?? "";
  } else {
    readingLines(t.lines).forEach((line, i) => {
      const at = { x: r2(box.x + lineStart(t, i)), y: r2(box.y + (t.baseline_offsets[i] ?? 0)) };
      const span = styled(el(doc, "tspan", { ...at, ...READING_ORDER }), style);
      span.textContent = line;
      // (the space is not drawn: it is for the search in the page and the clipboard)
      if (i && !ONE_WORD.test(`${t.lines[i - 1]}\n${t.lines[i]}`)) text.append(" ");
      text.append(span);
    });
  }
  return text;
}

/** The elements of a label, at the box they are first drawn for. */
function labelElement(doc: Document, p: Placement, o: RenderOptions, cls: string): SVGGElement {
  // (with a transition for everything, `*`, it would trail behind a map)
  const g = styled(el(doc, "g", { class: `${cls}-item`, "data-id": p.id }), "transition:none");
  if (p.parts && p.parts.length) {
    for (const part of p.parts) {
      if (part.type === "text" && part.text) g.appendChild(textElement(doc, part.box, part.text, o, cls));
      else o.renderPart?.(part, p, g);
    }
  } else if (p.text) {
    g.appendChild(textElement(doc, p.box!, p.text, o, cls));
  } else {
    o.renderPart?.({ type: "box", box: p.box! }, p, g);
  }
  for (const t of Array.from(g.children)) {
    if (t.tagName.toLowerCase() === "text") {
      t.setAttribute("data-id", p.id);
      o.decorate?.(t as SVGTextElement, p);
    }
  }
  return g;
}

/**
 * Whether two placements of a label look the same apart from their place. (While labels only
 * move, `LabelMotion` hands on the same `text`.)
 */
function alike(p: Placement, q: Placement): boolean {
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const size = (a: Box, b: Box) => r2(a.w) === r2(b.w) && r2(a.h) === r2(b.h);
  const [a, b] = [p.box!, q.box!];
  if (p.anchor_side !== q.anchor_side || leadersOf(p).length !== leadersOf(q).length || !size(a, b) || !same(p.text, q.text)) return false;
  if (p.parts?.length !== q.parts?.length) return false;
  return (p.parts ?? []).every(({ box, text, ...rest }, i) => {
    const { box: other, text: words, ...others } = q.parts![i]!;
    const inside = r2(box.x - a.x) === r2(other.x - b.x) && r2(box.y - a.y) === r2(other.y - b.y);
    return inside && size(box, other) && same(text, words) && same(rest, others);
  });
}

/** What `renderLabels` has drawn into a group. */
interface Drawing {
  leaders: SVGGElement;
  texts: SVGGElement;
  /** The attributes of both. */
  look: string;
  options: RenderOptions;
  /** The labels by id, each as it was first drawn. */
  labels: Map<string, { p: Placement; g: SVGGElement; leaders: SVGPathElement[] }>;
}

const drawings = new WeakMap<Element, Drawing>();

/** Sets the attributes of `e` that are others so far; an empty one goes. */
function set(e: Element, attrs: Record<string, string>): void {
  for (const k in attrs) {
    const v = attrs[k]!;
    if (v === (e.getAttribute(k) ?? "")) continue;
    if (v) e.setAttribute(k, v);
    else e.removeAttribute(k);
  }
}

/** Makes `es` the children of `parent`, and moves none that is where it belongs. */
function fill(parent: Element, es: readonly Element[]): void {
  const kept = new Set<Node>(es);
  let at = parent.firstChild;
  for (const e of es) {
    while (at && !kept.has(at)) {
      const next: ChildNode | null = at.nextSibling;
      at.remove();
      at = next;
    }
    if (at === e) at = at.nextSibling;
    else parent.insertBefore(e, at);
  }
  while (at) {
    const next: ChildNode | null = at.nextSibling;
    at.remove();
    at = next;
  }
}

/**
 * Replaces the content of `group` with the placed labels and leaders of `result` (canvas
 * px). Labels get `data-id` attributes; leaders are drawn below the texts. A label of the last
 * call that only moves keeps its element: the browser has less to do in the frames of a view
 * that moves, and a label replaced between the press and the release of a button is not
 * clicked. Another `decorate` or `renderPart` draws all labels anew.
 */
export function renderLabels(group: SVGGElement | Element, result: LabelResult, options: RenderOptions): void {
  const doc = group.ownerDocument;
  const cls = options.className ?? "la";
  const leaderAttrs = {
    class: `${cls}-leaders`,
    fill: "none",
    stroke: options.leaderStroke ?? "currentColor",
    "stroke-width": options.leaderWidth ?? 1,
  };
  const f = options.font;
  // What each text has in its style is here for documents without CSS: the boxes are laid out
  // from the text's left and its alphabetic baseline.
  const textAttrs: Record<string, string | number> = {
    class: `${cls}-texts`,
    "font-family": cssFamilies(f.family),
    "font-size": f.size,
    "font-weight": f.weight,
    "font-style": f.italic ? "italic" : "normal",
    "text-anchor": "start",
    "dominant-baseline": "alphabetic",
    direction: "ltr",
    fill: options.fill ?? "currentColor",
  };
  if (options.halo) {
    Object.assign(textAttrs, {
      stroke: options.halo,
      "stroke-width": options.haloWidth ?? 3,
      "stroke-linejoin": "round",
      "paint-order": "stroke",
    });
  }
  const look = JSON.stringify([leaderAttrs, textAttrs]);
  let d = drawings.get(group);
  const own = d && group.childNodes.length === 2 && group.firstChild === d.leaders && group.lastChild === d.texts;
  if (!d || !own || d.look !== look || d.options.decorate !== options.decorate || d.options.renderPart !== options.renderPart) {
    d = { leaders: el(doc, "g", leaderAttrs), texts: el(doc, "g", textAttrs), look, options, labels: new Map() };
    drawings.set(group, d);
    group.replaceChildren(d.leaders, d.texts);
  }
  const labels: Drawing["labels"] = new Map();
  const leaders: Element[] = [];
  const texts: Element[] = [];
  const opacityOf = (v: number | undefined): string => (v !== undefined && v < 1 ? String(r3(v)) : "");
  for (const p of result.placements) {
    if (!p.placed || !p.box) continue;
    const was = d.labels.get(p.id);
    const l = was && alike(was.p, p) ? was : { p, g: labelElement(doc, p, options, cls), leaders: was?.leaders ?? [] };
    labels.set(p.id, l);
    leadersOf(p).forEach((leader, i) => {
      // (a page may fill every path, for its icons)
      const path = (l.leaders[i] ??= styled(el(doc, "path", {}), "fill:none;transition:none"));
      set(path, {
        // a stub (placement.stubs) also gets the class `la-stub`, to be drawn more lightly
        class: leader.stub ? `${cls}-leader ${cls}-stub` : `${cls}-leader`,
        d: leaderPath(leader),
        "data-id": leader.member ?? p.id,
        opacity: opacityOf(options.leaderOpacity?.get(p.id) ?? options.opacity?.get(p.id)),
      });
      leaders.push(path);
    });
    if (!l.g.childNodes.length) continue;
    const { x, y } = l.p.box!;
    const [dx, dy] = [r2(p.box.x - x), r2(p.box.y - y)];
    // a turned label (the label of an area along it): drawn upright in its box, then turned
    // about the box's center
    const turn = p.rotation ? `rotate(${r3(p.rotation)} ${r2(x + p.box.w / 2)} ${r2(y + p.box.h / 2)})` : "";
    set(l.g, { transform: `${dx || dy ? `translate(${dx} ${dy}) ` : ""}${turn}`.trim(), opacity: opacityOf(options.opacity?.get(p.id)) });
    texts.push(l.g);
  }
  d.labels = labels;
  fill(d.leaders, leaders);
  fill(d.texts, texts);
}

/**
 * A copy of `result` with every placed label (and its leaders) moved by its anchor's
 * displacement, for following moving anchors (pan/zoom) until the next solve.
 */
export function followAnchors(result: LabelResult, before: Anchors, after: Anchors): LabelResult {
  const placements = result.placements.map((p) => {
    const a = before.get(p.id);
    const b = after.get(p.id);
    if (!p.placed || !p.box || !a || !b) return b || !p.placed ? p : { ...p, placed: false };
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (dx === 0 && dy === 0 && a[2] === b[2]) return p;
    const move = (q: readonly number[]): [number, number] => [q[0]! + dx, q[1]! + dy];
    const moveLeader = (l: Leader): Leader => ({
      ...l,
      points: l.points.map(move) as Leader["points"],
      port: move(l.port),
      underline: l.underline ? l.underline.map(move) : l.underline,
      curve: l.curve ? l.curve.map(move) : l.curve,
    });
    const out: Placement = { ...p, ...moved({ box: p.box, rotation: p.rotation }, a, b) };
    if (p.leader) out.leader = moveLeader(p.leader);
    if (p.leaders) out.leaders = p.leaders.map(moveLeader);
    if (p.parts) out.parts = p.parts.map((part) => ({ ...part, box: { ...part.box, x: part.box.x + dx, y: part.box.y + dy } }));
    return out;
  });
  return { ...result, placements };
}
