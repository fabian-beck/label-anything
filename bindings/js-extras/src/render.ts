/** Draws a result as SVG: one `<path>` per leader and one `<text>` per label. */
import type { LabelResult } from "@label-anything/core";
import type { CssFont } from "./measure.js";
import { SVG_NS } from "./svg.js";

export type Placement = LabelResult["placements"][number];
type Leader = NonNullable<Placement["leader"]>;
type TextInfo = NonNullable<Placement["text"]>;
type Box = NonNullable<Placement["box"]>;

export interface RenderOptions {
  /** The font the labels were measured with. */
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
  /** Draws icon/box parts of composite labels (default: nothing). */
  renderPart?: (part: NonNullable<Placement["parts"]>[number], placement: Placement, parent: SVGGElement) => void;
  /** Called for each label element, e.g. to add event handlers or titles. */
  decorate?: (text: SVGTextElement, placement: Placement) => void;
  /** Opacity per label id, e.g. of labels fading in or out (`LabelMotion`); absent: 1. */
  opacity?: ReadonlyMap<string, number>;
  /** Opacity of the leaders per label id (absent: the label's). */
  leaderOpacity?: ReadonlyMap<string, number>;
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

/** An element to draw. */
interface Shape {
  tag: "g" | "path" | "text" | "tspan";
  /** The same names for every element of a kind; `undefined`: without the attribute. */
  attrs: Record<string, string | number | undefined>;
  text?: string;
  /** Its children; a function draws one into the element itself (`renderPart`). */
  kids?: (Shape | ((parent: SVGGElement) => void))[];
  /** The element it was drawn as. */
  e?: SVGElement;
}

/** Draws `s`: as the element of `last`, changed where the two differ, unless it has other children. */
function draw(doc: Document, s: Shape, last?: Shape): SVGElement {
  const old = last?.kids?.length === s.kids?.length ? last : undefined;
  const e = old?.e ?? (doc.createElementNS(SVG_NS, s.tag) as SVGElement);
  for (const k in s.attrs) {
    const v = s.attrs[k];
    if (v === old?.attrs[k]) continue;
    if (v === undefined) e.removeAttribute(k);
    else e.setAttribute(k, String(v));
  }
  if (s.text !== old?.text) e.textContent = s.text ?? "";
  s.kids?.forEach((kid, i) => {
    if (typeof kid === "function") return kid(e as SVGGElement);
    const was = old?.kids?.[i] as Shape | undefined;
    const c = draw(doc, kid, was);
    if (!was) e.appendChild(c);
    else if (c !== was.e) was.e!.replaceWith(c);
  });
  return (s.e = e);
}

/** Makes `es` the children of `parent`, and moves none that is where it belongs. */
function fill(parent: Element, es: readonly Element[]): void {
  let kept: Set<Node> | undefined;
  let at = parent.firstChild;
  const drop = () => {
    const next = at!.nextSibling;
    at!.remove();
    at = next;
  };
  for (const e of es) {
    while (at && at !== e && !(kept ??= new Set(es)).has(at)) drop();
    if (at === e) at = at.nextSibling;
    else parent.insertBefore(e, at);
  }
  while (at) drop();
}

function textShape(id: string, box: Box, t: TextInfo, o: RenderOptions, cls: string): Shape {
  const at = (i: number) => ({ x: r2(box.x + lineStart(t, i)), y: r2(box.y + (t.baseline_offsets[i] ?? 0)) });
  const attrs = {
    class: `${cls}-label`,
    ...at(0),
    "font-size": t.font_size !== o.font.size ? r2(t.font_size) : undefined,
    "font-weight": t.font_weight !== o.font.weight ? t.font_weight : undefined,
    "data-id": id,
  };
  if (t.lines.length === 1) return { tag: "text", attrs, text: t.lines[0]! };
  return { tag: "text", attrs, kids: t.lines.map((line, i) => ({ tag: "tspan", attrs: at(i), text: line })) };
}

/** What `drawLabels` left in a group. */
export interface Drawing {
  leaders: SVGElement;
  texts: SVGElement;
  labels: Map<string, { leaders: Shape[]; item: Shape }>;
}

/**
 * Replaces the content of `group` with the placed labels and leaders of `result` (canvas
 * px). Labels get `data-id` attributes; leaders are drawn below the texts.
 */
export function renderLabels(group: SVGGElement | Element, result: LabelResult, options: RenderOptions): void {
  drawLabels(group, result, options);
}

/**
 * `renderLabels`, for the frames of a view that moves: with the drawing before it (`last`,
 * with the same options but the opacities) it changes the elements that are there where
 * they differ, which takes the browser a fraction of the time of new ones. The result is
 * the same. With `renderPart` or `decorate`, or when the group holds something else, all
 * elements are new.
 */
export function drawLabels(group: SVGGElement | Element, result: LabelResult, options: RenderOptions, last?: Drawing): Drawing {
  const doc = group.ownerDocument;
  const cls = options.className ?? "la";
  const { renderPart, decorate } = options;
  const own = last && group.childNodes.length === 2 && group.firstChild === last.leaders && group.lastChild === last.texts;
  const old = own && !renderPart && !decorate ? last : undefined;
  const labels: Drawing["labels"] = new Map();
  const leaders: SVGElement[] = [];
  const items: SVGElement[] = [];
  for (const p of result.placements) {
    if (!p.placed || !p.box) continue;
    const { box } = p;
    const was = old?.labels.get(p.id);
    const op = options.opacity?.get(p.id);
    const lop = options.leaderOpacity?.get(p.id) ?? op;
    const lines = leadersOf(p).map((leader, i) => {
      const line: Shape = {
        tag: "path",
        attrs: {
          // a stub (placement.stubs) also gets the class `la-stub`, to be drawn more lightly
          class: leader.stub ? `${cls}-leader ${cls}-stub` : `${cls}-leader`,
          d: leaderPath(leader),
          "data-id": leader.member ?? p.id,
          opacity: lop !== undefined && lop < 1 ? r3(lop) : undefined,
        },
      };
      leaders.push(draw(doc, line, was?.leaders[i]));
      return line;
    });
    const kids: NonNullable<Shape["kids"]> = [];
    const part = (q: NonNullable<Placement["parts"]>[number]) => {
      if (q.type === "text" && q.text) kids.push(textShape(p.id, q.box, q.text, options, cls));
      else if (renderPart) kids.push((g) => renderPart(q, p, g));
    };
    if (p.parts?.length) p.parts.forEach(part);
    else part(p.text ? { type: "text", box, text: p.text } : { type: "box", box });
    const item: Shape = {
      tag: "g",
      attrs: {
        class: `${cls}-item`,
        "data-id": p.id,
        opacity: op !== undefined && op < 1 ? r3(op) : undefined,
        // a turned label (the label of an area along it): drawn upright in its box, then
        // turned about the box's center
        transform: p.rotation ? `rotate(${r3(p.rotation)} ${r2(box.x + box.w / 2)} ${r2(box.y + box.h / 2)})` : undefined,
      },
      kids,
    };
    const g = draw(doc, item, was?.item);
    if (renderPart || decorate) {
      for (const t of Array.from(g.children)) {
        if (t.tagName.toLowerCase() !== "text") continue;
        t.setAttribute("data-id", p.id);
        decorate?.(t as SVGTextElement, p);
      }
    }
    if (g.hasChildNodes()) items.push(g);
    labels.set(p.id, { leaders: lines, item });
  }
  const f = options.font;
  const now: Drawing = {
    leaders:
      old?.leaders ??
      draw(doc, {
        tag: "g",
        attrs: { class: `${cls}-leaders`, fill: "none", stroke: options.leaderStroke ?? "currentColor", "stroke-width": options.leaderWidth ?? 1 },
      }),
    texts:
      old?.texts ??
      draw(doc, {
        tag: "g",
        attrs: {
          class: `${cls}-texts`,
          "font-family": f.family,
          "font-size": f.size,
          "font-weight": f.weight,
          "font-style": f.italic ? "italic" : "normal",
          // Boxes are laid out from the text's start and alphabetic baseline: pin both, since
          // hosts set them on ancestors (Observable Plot's <svg> has text-anchor="middle").
          "text-anchor": "start",
          "dominant-baseline": "alphabetic",
          fill: options.fill ?? "currentColor",
          ...(options.halo ? { stroke: options.halo, "stroke-width": options.haloWidth ?? 3, "stroke-linejoin": "round", "paint-order": "stroke" } : {}),
        },
      }),
    labels,
  };
  fill(now.leaders, leaders);
  fill(now.texts, items);
  if (!old) group.replaceChildren(now.leaders, now.texts);
  return now;
}

/**
 * A copy of `result` with every placed label (and its leaders) moved by its anchor's
 * displacement, for following moving anchors (pan/zoom) until the next solve.
 */
export function followAnchors(
  result: LabelResult,
  before: ReadonlyMap<string, readonly [number, number]>,
  after: ReadonlyMap<string, readonly [number, number]>,
): LabelResult {
  const placements = result.placements.map((p) => {
    const a = before.get(p.id);
    const b = after.get(p.id);
    if (!p.placed || !p.box || !a || !b) return b || !p.placed ? p : { ...p, placed: false };
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return p;
    const move = (q: readonly number[]): [number, number] => [q[0]! + dx, q[1]! + dy];
    const moveLeader = (l: Leader): Leader => ({
      ...l,
      points: l.points.map(move) as Leader["points"],
      port: move(l.port),
      underline: l.underline ? l.underline.map(move) : l.underline,
      curve: l.curve ? l.curve.map(move) : l.curve,
    });
    const out: Placement = { ...p, box: { ...p.box, x: p.box.x + dx, y: p.box.y + dy } };
    if (p.leader) out.leader = moveLeader(p.leader);
    if (p.leaders) out.leaders = p.leaders.map(moveLeader);
    if (p.parts) out.parts = p.parts.map((part) => ({ ...part, box: { ...part.box, x: part.box.x + dx, y: part.box.y + dy } }));
    return out;
  });
  return { ...result, placements };
}
