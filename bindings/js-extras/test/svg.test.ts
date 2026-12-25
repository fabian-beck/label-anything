// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { markBoxes, snapshotSvg } from "../src/svg.js";

/** The `<svg>` of a page with this markup. */
function page(html: string): SVGSVGElement {
  document.body.innerHTML = html;
  return document.querySelector("svg")!;
}

describe("snapshotSvg", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("leaves out what HTML allows and XML does not", () => {
    const svg = page(`<svg width="100" height="50" @click="a" inkscape:version="1">
      <!-- axis -- labels --><g inkscape:label="Layer 1" :class="b" (click)="c" data-n="1"><circle cx="20" cy="30" r="4"><title @click="t">Milan</title></circle></g>
      <sodipodi:namedview id="base"></sodipodi:namedview><text>Milan\u000bCity</text></svg>`);
    svg.querySelector("text")!.append(" Party \ud83c");
    const snapshot = snapshotSvg(svg, { marks: [svg.querySelector("circle")!] });
    const { boxes } = markBoxes(snapshot);
    expect(boxes[0]!.x).toBeCloseTo(16, 0);
    expect(snapshot.source).toContain("MilanCity Party <");
    expect(snapshot.source).toContain('data-n="1"');
    expect(svg.querySelector("g")!.getAttribute("inkscape:label")).toBe("Layer 1"); // the page is left alone
  });

  it("knows how long the browser draws a text, and which way it runs", () => {
    const svg = page(`<svg width="300" height="50" style="direction: rtl"><text x="290" y="20">Rich <!-- x --></text><text x="9"><tspan>a</tspan> b</text><text display="none">c</text></svg>`);
    for (const t of svg.querySelectorAll("text, tspan")) Object.assign(t, { getComputedTextLength: () => (t.hasAttribute("display") ? 0 : 120.5) });
    const { source } = snapshotSvg(svg);
    expect(source).toMatch(/<svg [^>]*style="[^"]*direction: ?rtl;/);
    expect(source).toMatch(/<text x="290" y="20"[^>]* textLength="120.5"/);
    expect(source).toMatch(/<text x="9"[^>]*><tspan[^>]* textLength="120.5"/);
    expect(source.match(/textLength/g)!.length).toBe(2);
    expect(markBoxes(snapshotSvg(svg, { marks: [svg.querySelector("text")!] })).boxes[0]).toMatchObject({ x: 169.5, w: 120.5 }); // from the right
    // without the page's styles, the text is what the attributes say
    expect(snapshotSvg(svg, { inlineStyles: false }).source).not.toContain("textLength");
  });

  it("tells marks with the same id apart", () => {
    document.body.innerHTML = `<svg width="100" height="50"><circle id="dot" cx="10" cy="20" r="5"/><circle id="dot" cx="80" cy="20" r="5"/></svg>`;
    const svg = document.querySelector("svg")!;
    const { boxes } = markBoxes(snapshotSvg(svg, { marks: [...svg.children] }));
    expect(boxes.map((b) => b?.x)).toEqual([5, 75]);
  });

  it("knows where a bar of length 0 or a circle without a radius is, unless it is hidden", () => {
    const bar = `<rect x="10" y="30" width="0" height="20"/>`;
    document.body.innerHTML = `<svg width="100" height="80">${bar}<circle cx="50" cy="60" r="0"/><g display="none">${bar}</g><path/></svg>`;
    const svg = document.querySelector("svg")!;
    const { boxes } = markBoxes(snapshotSvg(svg, { marks: [...svg.querySelectorAll("rect, circle, path")] }));
    const middles = boxes.map((b) => b && [Math.round(b.x + b.w / 2), Math.round(b.y + b.h / 2)]);
    expect(middles).toEqual([[10, 40], [50, 60], null, null]);
  });

  it("takes the size of an <svg> from the page, and from its viewBox if it has one", () => {
    const size = (attrs: string) => {
      const { scene } = markBoxes(snapshotSvg(page(`<svg ${attrs}></svg>`)));
      return [scene.width, scene.height];
    };
    expect(size('style="width: 640px; height: 400.5px"')).toEqual([640, 400.5]);
    expect(size('width="100%" height="300" style="width: 320px"')).toEqual([320, 300]);
    expect(size('viewBox="0 0 64 40" style="width: 640px; height: 400px"')).toEqual([64, 40]);
  });
});
