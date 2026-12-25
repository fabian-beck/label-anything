/**
 * The built-in SVG backend: `@label-anything/svg` behind the `SvgBackend` interface; port of
 * the `BuiltinSvg` of `rust/crates/la-core/src/env.rs`.
 *
 * @module
 */

import * as svg from "@label-anything/svg";
import { type Geom, type RegionGeom, type SvgBackend, type SvgDoc, type SvgRule, SvgRuleError } from "./env.js";
import { P, Rect } from "./geom/index.js";

function geomOf(g: svg.Geometry): Geom {
  switch (g.type) {
    case "polygon":
      return { kind: "polygon", rings: g.rings.map((r) => r.map((p) => new P(p[0], p[1]))), evenOdd: g.even_odd };
    case "polyline":
      return { kind: "polyline", points: g.points.map((p) => new P(p[0], p[1])), width: g.width, closed: g.closed };
    case "rect":
      return { kind: "rect", rect: new Rect(g.x, g.y, g.x + g.w, g.y + g.h) };
  }
}

class BuiltinDoc implements SvgDoc {
  constructor(private readonly scene: svg.Scene) {}

  warnings(): readonly svg.SvgError[] {
    return this.scene.warnings;
  }

  size(): [number, number] {
    return [this.scene.canvas_width, this.scene.canvas_height];
  }

  classify(rules: readonly SvgRule[], excludeIds: readonly string[]): [string, Geom][] {
    // report the first rule whose selector does not parse
    for (let i = 0; i < rules.length; i++) {
      const r = svg.parseSelector(rules[i]![0]);
      if (!r.ok) throw new SvgRuleError(i, r.error.message);
    }
    const classRules: svg.ClassRule[] = rules.map(([selector, cls]) => ({ selector, class: cls }));
    // excluded elements and their descendants (instance geometry belongs to the
    // outermost <use>)
    const excluded: [number, number][] = [];
    for (const id of excludeIds) {
      const e = svg.elementById(this.scene, id);
      if (e !== undefined) excluded.push([e, this.scene.elements[e]!.subtree_end]);
    }
    const out = svg.classify(this.scene, classRules);
    if (!out.ok) throw new SvgRuleError(0, out.error.message);
    const res: [string, Geom][] = [];
    for (const c of out.value) {
      const el = c.primitive.element;
      if (excluded.some(([a, b]) => el >= a && el < b)) continue;
      res.push([c.class, geomOf(c.primitive)]);
    }
    return res;
  }

  geometryById(id: string): Geom[] | null {
    const ps = svg.elementGeometry(this.scene, id);
    return ps === undefined ? null : svg.outline(ps).map(geomOf);
  }

  geometryBySelector(selector: string): Geom[] {
    const r = svg.select(this.scene, selector);
    if (!r.ok) throw new Error(r.error.message);
    return svg.outline(r.value).map(geomOf);
  }

  regions(selectors: readonly string[]): RegionGeom[] {
    // report the first rule whose selector does not parse
    for (let i = 0; i < selectors.length; i++) {
      const r = svg.parseSelector(selectors[i]!);
      if (!r.ok) throw new SvgRuleError(i, r.error.message);
    }
    const fills = svg.regions(this.scene, selectors);
    if (!fills.ok) throw new SvgRuleError(0, fills.error.message);
    const out: RegionGeom[] = [];
    for (const f of fills.value) {
      const g = geomOf(f.primitive);
      if (g.kind === "polygon") {
        out.push({ rule: f.rule, element: f.element, id: this.scene.elements[f.element]!.id, rings: g.rings, evenOdd: g.evenOdd });
      }
    }
    return out;
  }
}

/** The built-in SVG backend (`@label-anything/svg`, identical to `label-anything-svg`). */
export const BUILTIN_SVG: SvgBackend = {
  load(markup, canvas, tolerance, measure, ascent, descent) {
    const r = svg.parseSvg(markup, {
      canvas: canvas === null ? null : { width: canvas[0], height: canvas[1] },
      tolerance,
      measure,
      ascent,
      descent,
    });
    if (!r.ok) throw new Error(`${r.error.message} (${r.error.code})`);
    return new BuiltinDoc(r.value);
  },
};
