// Test engines: a fake one that records problems, and the Rust CLI (when built).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Box, LabelPlacement, LabelProblem, LabelResult, PlacedLabel, PlaceOptions } from "@label-anything/core";
import type { Engine } from "../src/engine.js";

type TextInfo = NonNullable<PlacedLabel["text"]>;

/** A text as in a result: what is not given is that of lines in the default font, which all start at `x_offset`. */
export function textInfo({ lines, x_offset = 0, ...other }: Partial<TextInfo> & Pick<TextInfo, "lines">): TextInfo {
  return {
    lines,
    used: "original",
    truncated: false,
    baseline_offsets: lines.map((_, i) => 11.4 + 14.4 * i),
    line_widths: lines.map((line) => 7.2 * line.length),
    x_offset,
    x_offsets: lines.map(() => x_offset),
    align: "center",
    font_size: 12,
    font_family: "default",
    font_weight: 400,
    scale: 1,
    ...other,
  };
}

/** A placed label with the fields that each has: to the right of its item. */
export function placedLabel(id: string, box: Box, more: Partial<PlacedLabel> = {}): PlacedLabel {
  return { id, placed: true, box, anchor: [box.x, box.y + box.h / 2], anchor_side: "right", model: "adjacent", leader: null, ...more };
}

export interface FakeEngine extends Engine {
  calls: { problem: LabelProblem; options: PlaceOptions }[];
  readonly last: { problem: LabelProblem; options: PlaceOptions };
}

/**
 * Places every label to the right of its anchor (after the mark), first come first
 * served; a label overlapping an earlier one is omitted.
 */
export function fakeEngine(): FakeEngine {
  const calls: FakeEngine["calls"] = [];
  return {
    calls,
    get last() {
      return calls[calls.length - 1]!;
    },
    place(problem, options = {}) {
      const p = (typeof problem === "string" ? JSON.parse(problem) : problem) as LabelProblem;
      calls.push({ problem: structuredClone(p), options });
      const f = p.defaults?.font ?? {};
      const size = f.size ?? 12;
      const boxes: { x: number; y: number; w: number; h: number }[] = [];
      const placements = p.items.map((item, i): LabelPlacement => {
        const id = item.id ?? String(i);
        const label = item.label as { type: string; text?: string; font?: { size?: number } };
        const text = label.type === "text" ? (label.text ?? "") : "";
        const s = label.font?.size ?? size;
        const m = options.measure?.(text, { family: String(f.family ?? "default"), size: s, weight: Number(f.weight ?? 400), italic: f.style === "italic" });
        const w = m?.width ?? text.length * s * 0.6;
        const h = s * 1.2;
        const a = item.anchor as { x: number; y: number; mark?: { r?: number; w?: number } };
        const r = a.mark?.r ?? (a.mark?.w ?? 0) / 2;
        const box = { x: a.x + r + 2, y: a.y - h / 2, w, h };
        if (boxes.some((b) => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h)) {
          return { id, placed: false, reason: "no_feasible_candidate" };
        }
        boxes.push(box);
        return placedLabel(id, box, { anchor: [a.x, a.y], text: textInfo({ lines: [text], baseline_offsets: [s * 0.95], font_size: s }) });
      });
      return { version: "1", placements, stats: {} } as unknown as LabelResult;
    },
  };
}

// (jsdom replaces the global URL, so build the path without it)
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../../rust/target/release/label-anything");

/** The Rust engine through its CLI (`label-anything place -`), if it has been built. */
export const cliEngine: Engine | undefined = existsSync(BIN)
  ? {
      place(problem) {
        const input = typeof problem === "string" ? problem : JSON.stringify(problem);
        return JSON.parse(execFileSync(BIN, ["place", "-"], { input, maxBuffer: 1 << 28 }).toString()) as LabelResult;
      },
    }
  : undefined;

/** Placed labels must not overlap each other. */
export function overlaps(result: LabelResult): string[] {
  const placed = result.placements.filter((p) => p.placed);
  const out: string[] = [];
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]!.box;
      const b = placed[j]!.box;
      if (a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6) {
        out.push(`${placed[i]!.id}/${placed[j]!.id}`);
      }
    }
  }
  return out;
}
