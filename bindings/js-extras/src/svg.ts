/**
 * Live SVG → markup for `obstacles.svg`: computed styles are inlined (so that stylesheet
 * rules such as `path.line { fill: none }` are seen by the engine's SVG parser), the label
 * layer itself is left out, and labeled marks get ids for `svg_id` / `auto_mark_items`. What
 * an HTML page may hold and XML may not is left out as well: it draws nothing.
 */
import { elementById, elementGeometry, parseSvg, type Scene } from "@label-anything/svg";

export const SVG_NS = "http://www.w3.org/2000/svg";

/** Inherited properties: inlined only where they differ from the parent's computed value. */
const PAINT = ["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "visibility"];
const INHERITED = [...PAINT, "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline", "direction"];
/** Elements that draw no text and no children (a `<title>`): only their paint shows. */
const SHAPES = new Set(["circle", "ellipse", "line", "path", "polygon", "polyline", "rect"]);
/** Non-inherited properties and their initial value: inlined only when not at it. */
const OWN = [["display", "inline"], ["opacity", "1"], ["vector-effect", "none"]] as const;

/** Names XML allows (the ASCII ones). HTML also has `@click`, or `inkscape:label` with no declared prefix. */
const XML_NAME = /^[A-Za-z_][\w.-]*$/;
/** Comments (HTML allows `--` in them) and the characters XML does not allow. */
const NOT_XML = /<!--[^]*?-->|[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

export interface SnapshotOptions {
  /** Elements that will be labeled: they get an id (if they have none of their own) for `svg_id`. */
  marks?: readonly Element[];
  /** Subtrees to leave out (e.g. the label layer). */
  exclude?: (element: Element) => boolean;
  /** Inline computed styles (default: when `getComputedStyle` exists). */
  inlineStyles?: boolean;
}

export interface SvgSnapshot {
  /** Serialized SVG markup. */
  source: string;
  /** Per requested mark: its id in the markup. */
  ids: string[];
}

let snapshotCounter = 0;

export function snapshotSvg(root: SVGSVGElement | Element, options: SnapshotOptions = {}): SvgSnapshot {
  const marks = options.marks ?? [];
  const wanted = new Map<Element, number>();
  marks.forEach((m, i) => wanted.set(m, i));
  const ids: string[] = new Array(marks.length).fill("");
  const view = root.ownerDocument?.defaultView;
  const computed =
    options.inlineStyles !== false && view && typeof view.getComputedStyle === "function"
      ? (e: Element) => view.getComputedStyle(e)
      : undefined;
  const prefix = `la${(snapshotCounter++).toString(36)}m`;
  let next = 0;
  /** The ids met so far: an id means the first element that has it. */
  const taken = new Set<string>();
  const clone = root.cloneNode(true) as Element;

  const walk = (a: Element, b: Element, parentStyle: readonly string[] | undefined, shows = true): void => {
    const style = computed && shows ? inlineStyle(a, b, computed(a), parentStyle) : undefined;
    const length = style ? textLength(a) : 0;
    if (length > 0) b.setAttribute("textLength", String(length));
    for (const n of b.getAttributeNames()) if (!XML_NAME.test(n) && !b.getAttributeNode(n)?.namespaceURI) b.removeAttribute(n);
    const k = wanted.get(a);
    let id = b.getAttribute("id");
    if (k !== undefined) {
      if (!id || taken.has(id)) {
        id = `${prefix}${next++}`;
        b.setAttribute("id", id);
      }
      ids[k] = id;
      // a bar of length 0 draws nothing, but its label has a place all the same
      for (const n of ["width", "height", "r"]) if (Number.parseFloat(b.getAttribute(n) ?? "") === 0) b.setAttribute(n, "0.01");
    }
    if (id) taken.add(id);
    const within = shows && !SHAPES.has(a.localName);
    let ca = a.firstElementChild;
    let cb = b.firstElementChild;
    while (ca && cb) {
      const na = ca.nextElementSibling;
      const nb = cb.nextElementSibling;
      if (options.exclude?.(ca) || !XML_NAME.test(ca.localName)) b.removeChild(cb);
      else walk(ca, cb, style, within);
      ca = na;
      cb = nb;
    }
  };
  walk(root, clone, undefined);
  // without a viewBox, the drawing is as large as the page lays it out, whatever its attributes say
  if (!clone.hasAttribute("viewBox")) {
    const cs = view?.getComputedStyle?.(root);
    for (const side of ["width", "height"]) {
      const size = cs?.getPropertyValue(side) ?? "";
      if (size.endsWith("px") && Number.parseFloat(size) > 0) clone.setAttribute(side, size);
    }
  }
  const XS = (root.ownerDocument?.defaultView as { XMLSerializer?: new () => { serializeToString(n: Node): string } } | null)?.XMLSerializer;
  let source: string;
  if (XS) {
    source = new XS().serializeToString(clone); // declares the SVG namespace itself
  } else {
    source = clone.outerHTML;
    if (!/^<svg[^>]*\sxmlns=/.test(source)) source = source.replace(/^<svg/, `<svg xmlns="${SVG_NS}"`);
  }
  return { source: source.replace(NOT_XML, ""), ids };
}

/**
 * How long the browser draws a text or a line of one: in its own font, with the page's spacing
 * and capitals. 0 where it draws none, where the page says it, and for a text with parts.
 */
function textLength(e: Element): number {
  if (!/^(text|tspan|textPath)$/.test(e.localName) || e.hasAttribute("textLength") || e.querySelector("tspan,textPath,a")) return 0;
  try {
    return (e as SVGTextContentElement).getComputedTextLength?.() ?? 0;
  } catch {
    return 0; // (Firefox, for a text that is not drawn)
  }
}

/** Inlines the computed styles `cs` of `a` in its copy `b`; gives the inherited ones, in the order of `INHERITED`. */
function inlineStyle(a: Element, b: Element, cs: CSSStyleDeclaration, parent: readonly string[] | undefined): string[] {
  let css = "";
  const mine = (SHAPES.has(a.localName) ? PAINT : INHERITED).map((p, i) => {
    const v = cs.getPropertyValue(p);
    if (v && v !== parent?.[i]) css += `${p}:${v};`;
    return v;
  });
  for (const [p, initial] of OWN) {
    const v = cs.getPropertyValue(p);
    if (v && v !== initial) css += `${p}:${v};`;
  }
  // (a strict content security policy forbids the attribute)
  if (css && "style" in b) (b as SVGElement).style.cssText = css;
  const r = a.localName === "circle" && cs.getPropertyValue("r");
  if (r) b.setAttribute("r", r);
  // What CSS moves is where the browser says, relative to its parent.
  const given = (p: string) => !["", "none"].includes(cs.getPropertyValue(p));
  if (["translate", "rotate", "scale"].some(given) || (!a.hasAttribute("transform") && given("transform"))) {
    const t = transformFrom(a.parentElement, a);
    if (t) {
      b.setAttribute("transform", t);
      // (what the element's own style says of it is in the matrix)
      for (const p of ["transform", "transform-origin", "transform-box", "translate", "rotate", "scale"]) (b as SVGElement).style.removeProperty(p);
    }
  }
  return mine;
}

/**
 * What `transform` shows the user units of `inner` in those of `outer`, as the browser lays them
 * out; empty where it does not.
 */
export function transformFrom(outer: Element | null, inner: Element): string {
  const from = (outer as Partial<SVGGraphicsElement> | null)?.getScreenCTM?.();
  const to = (inner as Partial<SVGGraphicsElement>).getScreenCTM?.();
  if (!from || !to || from.a * from.d === from.b * from.c) return "";
  const m = from.inverse().multiply(to);
  return `matrix(${m.a},${m.b},${m.c},${m.d},${m.e},${m.f})`;
}

/** The root's viewBox mapping (root user units → viewport px) as an SVG matrix. */
export function viewBoxMatrix(scene: Scene, preserveAspectRatio: string | null): [number, number, number, number, number, number] {
  const vb = scene.view_box;
  if (!vb) return [1, 0, 0, 1, 0, 0];
  const [vx, vy, vw, vh] = vb;
  const W = scene.width;
  const H = scene.height;
  let sx = W / vw;
  let sy = H / vh;
  const [align = "xMidYMid", meet = "meet"] = (preserveAspectRatio ?? "").trim().split(/\s+/).filter(Boolean);
  let tx = 0;
  let ty = 0;
  if (align !== "none") {
    const s = meet === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = s;
    if (align.includes("xMid")) tx = (W - vw * s) / 2;
    else if (align.includes("xMax")) tx = W - vw * s;
    if (align.includes("YMid")) ty = (H - vh * s) / 2;
    else if (align.includes("YMax")) ty = H - vh * s;
  }
  return [sx, 0, 0, sy, tx - vx * sx, ty - vy * sy];
}

/** Inverse of an axis-aligned scale + translate matrix, as an SVG transform attribute. */
export function inverseTransform(m: readonly number[]): string {
  const [a, , , d, e, f] = m as [number, number, number, number, number, number];
  if (a === 1 && d === 1 && e === 0 && f === 0) return "";
  return `matrix(${1 / a},0,0,${1 / d},${-e / a},${-f / d})`;
}

export interface ParsedMarks {
  scene: Scene;
  /** Bounding box (canvas px) per requested id, or null when the element draws nothing. */
  boxes: ({ x: number; y: number; w: number; h: number } | null)[];
}

/**
 * The line an element draws, in canvas px: its points and stroke width when the element
 * (with its descendants) draws exactly one open stroked line and fills nothing — a
 * `<line>`, a `<polyline>`, an unfilled `<path>` of one subpath. Else `null`.
 */
export function markLine(scene: Scene, id: string): { points: [number, number][]; width: number } | null {
  const prims = id ? elementGeometry(scene, id) : undefined;
  if (!prims || prims.length !== 1) return null;
  const p = prims[0]!;
  if (p.type !== "polyline" || p.closed || p.points.length < 2) return null;
  return { points: p.points.map((q) => [q[0], q[1]] as [number, number]), width: p.width };
}

/** Parses the snapshot with the engine's own SVG parser and looks up the marks' boxes. */
export function markBoxes(snapshot: SvgSnapshot): ParsedMarks {
  const parsed = parseSvg(snapshot.source);
  if (!parsed.ok) throw new Error(`@label-anything/extras: cannot parse the SVG (${parsed.error.code}: ${parsed.error.message})`);
  const scene = parsed.value;
  const boxes = snapshot.ids.map((id) => {
    const i = id ? elementById(scene, id) : undefined;
    return i === undefined ? null : scene.elements[i]!.bbox;
  });
  return { scene, boxes };
}
