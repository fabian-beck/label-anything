/** Draws a result as SVG: one `<path>` per leader and one `<text>` per label. */
import type { LabelResult } from "@label-anything/core";
import { cssFont, namedFamily, type CssFont } from "./measure.js";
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

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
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

/** Where line `i` of a text layout starts, relative to its box: aligned (`x_offsets`), else at the text block's edge. */
export function lineStart(t: TextInfo, i: number): number {
  return t.x_offsets?.[i] ?? t.x_offset ?? 0;
}

/** What, besides the font, moves the letters of a text: as the labels were measured and laid out. */
const TEXT_STYLE =
  "letter-spacing:0;word-spacing:0;text-transform:none;text-anchor:start;dominant-baseline:alphabetic;direction:ltr;writing-mode:horizontal-tb";
/** Every line starts at the left of its box, but its letters decide the reading order (Hebrew, Arabic). */
const READING_ORDER = { "unicode-bidi": "plaintext" };
/** Two lines without a space between them: a word broken after its hyphen or slash, Chinese or Japanese. */
const ONE_WORD = /\S[-/\\_|]\n|[\u2E80-\u9FFF]\n[\u2E80-\u9FFF]/;

function textElement(doc: Document, box: Box, t: TextInfo, o: RenderOptions, cls: string): SVGTextElement {
  const x = box.x + lineStart(t, 0);
  const attrs: Record<string, string | number> = { class: `${cls}-label`, x: r2(x), y: r2(box.y + (t.baseline_offsets[0] ?? 0)), ...READING_ORDER };
  const font = { ...o.font, family: namedFamily(t.font_family) ?? o.font.family, size: r2(t.font_size), weight: t.font_weight ?? o.font.weight };
  if (font.family !== o.font.family) attrs["font-family"] = font.family;
  if (font.size !== o.font.size) attrs["font-size"] = font.size;
  if (font.weight !== o.font.weight) attrs["font-weight"] = font.weight;
  const text = el(doc, "text", attrs);
  // A rule of the page (`.chart text { … }`) wins over the attributes, but not over the style.
  // Set by the attribute `style`, a content security policy could forbid it.
  if (text.style) text.style.cssText = `font:${cssFont(font)};${TEXT_STYLE}`;
  if (t.lines.length === 1) {
    text.textContent = t.lines[0] ?? "";
  } else {
    t.lines.forEach((line, i) => {
      const span = el(doc, "tspan", { x: r2(box.x + lineStart(t, i)), y: r2(box.y + (t.baseline_offsets[i] ?? 0)), ...READING_ORDER });
      span.textContent = line;
      // (the space is not drawn: it is for the search in the page and the clipboard)
      if (i && !ONE_WORD.test(`${t.lines[i - 1]}\n${line}`)) text.append(" ");
      text.append(span);
    });
  }
  return text;
}

/** The elements of a label, at the box they are first drawn for. */
function labelElement(doc: Document, p: Placement, o: RenderOptions, cls: string): SVGGElement {
  const g = el(doc, "g", { class: `${cls}-item`, "data-id": p.id });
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

/** What `labelElement` draws, apart from its place: a label is drawn anew when this changes. */
function contentOf(p: Placement): string {
  const b = p.box!;
  const parts = p.parts?.map(({ box: q, ...part }) => [part, r2(q.x - b.x), r2(q.y - b.y), r2(q.w), r2(q.h)]);
  return JSON.stringify([p.anchor_side, leadersOf(p).length, r2(b.w), r2(b.h), p.text, parts]);
}

/** What `renderLabels` has drawn into a group. */
interface Drawing {
  leaders: SVGGElement;
  texts: SVGGElement;
  /** The attributes of both. */
  look: string;
  options: RenderOptions;
  /** The labels by id, each with the corner of the box it was drawn for. */
  labels: Map<string, { g: SVGGElement; content: string; x: number; y: number }>;
}

const drawings = new WeakMap<Element, Drawing>();

const setOrRemove = (e: Element, name: string, value: string): void => (value ? e.setAttribute(name, value) : e.removeAttribute(name));

/**
 * Replaces the content of `group` with the placed labels and leaders of `result` (canvas
 * px). Labels get `data-id` attributes; leaders are drawn below the texts. A label of the last
 * call that only moves keeps its element, for replaced between the press and the release of a
 * button it is not clicked. Another `decorate` or `renderPart` draws all labels anew.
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
    "font-family": f.family,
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
  const kept = d?.look === look && d.options.decorate === options.decorate && d.options.renderPart === options.renderPart;
  if (!d || !kept || group.firstChild !== d.leaders || group.lastChild !== d.texts) {
    d = { leaders: el(doc, "g", leaderAttrs), texts: el(doc, "g", textAttrs), look, options, labels: new Map() };
    drawings.set(group, d);
    group.replaceChildren(d.leaders, d.texts);
  }
  const placed = result.placements.filter((p) => p.placed && p.box);
  const opacityOf = (v: number | undefined): string => (v !== undefined && v < 1 ? String(r3(v)) : "");

  d.leaders.replaceChildren();
  for (const p of placed) {
    for (const leader of leadersOf(p)) {
      // a stub (placement.stubs) also gets the class `la-stub`, to be drawn more lightly
      const kind = leader.stub ? `${cls}-leader ${cls}-stub` : `${cls}-leader`;
      const path = el(doc, "path", { class: kind, d: leaderPath(leader), "data-id": leader.member ?? p.id });
      setOrRemove(path, "opacity", opacityOf(options.leaderOpacity?.get(p.id) ?? options.opacity?.get(p.id)));
      d.leaders.appendChild(path);
    }
  }

  const contents = new Map(placed.map((p) => [p.id, contentOf(p)]));
  for (const [id, l] of d.labels) {
    if (contents.get(id) === l.content) continue;
    l.g.remove();
    d.labels.delete(id);
  }
  let last: Element | null = null;
  for (const p of placed) {
    const box = p.box!;
    let l = d.labels.get(p.id);
    if (!l) {
      l = { g: labelElement(doc, p, options, cls), content: contents.get(p.id)!, x: box.x, y: box.y };
      if (!l.g.childNodes.length) continue;
      d.texts.insertBefore(l.g, last ? last.nextSibling : d.texts.firstChild);
      d.labels.set(p.id, l);
    }
    last = l.g;
    const [dx, dy] = [r2(box.x - l.x), r2(box.y - l.y)];
    // a turned label (the label of an area along it): drawn upright in its box, then turned
    // about the box's center
    const turn = p.rotation ? `rotate(${r3(p.rotation)} ${r2(l.x + box.w / 2)} ${r2(l.y + box.h / 2)})` : "";
    setOrRemove(l.g, "transform", `${dx || dy ? `translate(${dx} ${dy}) ` : ""}${turn}`.trim());
    setOrRemove(l.g, "opacity", opacityOf(options.opacity?.get(p.id)));
  }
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
