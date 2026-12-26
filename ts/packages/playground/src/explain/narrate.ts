/**
 * What each step of a trace means, in words: a title and a short explanation built from
 * the numbers of the event (costs, counts) and the names of the items.
 */
import type { TraceCandidate, TraceEvent } from "@label-anything/core";
import { type Explained, type Visit, candText } from "./model.js";

export interface Narration {
  title: string;
  /** HTML (names are escaped). */
  html: string;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export const fmtCost = (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : (Math.abs(v) < 0.005 ? 0 : v).toFixed(2));
const fmtInt = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string => `${fmtInt(n)} ${n === 1 ? one : many}`;

const DIRS = ["right", "bottom-right", "bottom", "bottom-left", "left", "top-left", "top", "top-right"];
const ARROWS = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];

/** The direction from an item's anchor to the center of a candidate box (index into `DIRS`). */
function direction(ex: Explained, c: TraceCandidate): number {
  const a = ex.trace.items[c.item]!.anchor;
  const dx = c.box[0] + c.box[2] / 2 - a[0];
  const dy = c.box[1] + c.box[3] / 2 - a[1];
  const ang = Math.atan2(dy, dx);
  return ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8;
}

/** A short name of a candidate's position: `top-right`, `near top (slider)`, `leader ↗`, `inside`. */
export function where(ex: Explained, cid: number): string {
  const c = ex.trace.candidates[cid]!;
  switch (c.model) {
    case "adjacent":
      return c.side;
    case "slider":
      return `near ${c.side}`;
    case "internal":
      return "inside";
    case "distant":
      return `leader ${ARROWS[direction(ex, c)]}`;
    case "boundary":
      return "in the margin";
    case "fan":
      return `fan ${ARROWS[direction(ex, c)]}`;
    default:
      return c.model;
  }
}

/** A longer description: `top-right of its mark`, `away from it on a leader to the bottom-left`. */
function whereLong(ex: Explained, cid: number): string {
  const c = ex.trace.candidates[cid]!;
  switch (c.model) {
    case "adjacent":
      return `at the ${c.side}`;
    case "slider":
      return `beside its mark, slid toward the ${c.side}`;
    case "internal":
      return "inside its area";
    case "distant":
      return `away from its mark, with a leader to the ${DIRS[direction(ex, c)]}`;
    case "boundary":
      return "in a column in the margin, with a leader";
    case "fan":
      return "in a fan column, with a leader";
    default:
      return c.model;
  }
}

function name(ex: Explained, i: number): string {
  return `<b>${esc(ex.trace.items[i]!.text)}</b>`;
}

function names(ex: Explained, items: readonly number[], max = 6): string {
  const shown = items.slice(0, max).map((i) => name(ex, i));
  if (items.length > max) shown.push(`${items.length - max} more`);
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

export const STEP_TEXT: Record<string, string> = {
  alternatives: "the label's shorter alternative texts",
  wrap: "the text on two or three balanced lines",
  truncate: "the text cut short",
  distant: "places away from the mark, on a leader",
  boundary: "places at the edge of the canvas, on a leader",
  omit: "no label",
};

function stepText(step: string): string {
  if (step.startsWith("shrink:")) return `the font scaled by ${step.slice(7)}`;
  return STEP_TEXT[step] ?? step;
}

const REASONS: Record<string, string> = {
  omitted_by_priority: "labels at least as important take all its places",
  no_feasible_candidate: "all its candidates break a hard rule",
  budget_exhausted: "the time ran out",
  keep_with: "its keep_with set could not be placed together",
  grouped: "a group label covers it",
  outside: "it lies too far outside the view",
};

/** The narration of event `k`. */
export function narrate(ex: Explained, k: number): Narration {
  const e = ex.event(k);
  const tr = ex.trace;
  const n = tr.items.length;
  switch (e.type) {
    case "phase":
      return phaseIntro(ex, k, e.phase);
    case "generate": {
      const cs = e.cands.map((c) => tr.candidates[c]!);
      const kept = cs.filter((c) => c.fate === "kept");
      const usable = kept.filter((c) => c.feasible === true);
      const bad = kept.filter((c) => c.feasible === false);
      const pruned = cs.filter((c) => c.fate === "pruned").length;
      const blocked = cs.filter((c) => c.fate === "blocked").length;
      let best = -1;
      for (const c of e.cands) {
        const t = tr.candidates[c]!;
        if (t.fate === "kept" && t.feasible && (best < 0 || (t.cost ?? Infinity) < (tr.candidates[best]!.cost ?? Infinity))) best = c;
      }
      const models = [...new Set(cs.map((c) => c.model))];
      const during = ex.groupAt(k).id !== "candidates";
      // ladder candidates are evaluated lazily, once they are free
      const lazy = kept.length > 0 && kept.every((c) => c.cost === null);
      const parts: string[] = [];
      if (during) {
        const step = stepOfLevel(ex, k, e.item);
        parts.push(
          e.level === 0
            ? `${name(ex, e.item)} gets candidates on leaders only now, as one could be cheaper than the free places beside its mark. `
            : `New candidates for ${name(ex, e.item)} from ladder step ${e.level}${step ? ` (<i>${esc(step)}</i>)` : ""}. `,
        );
      }
      if (cs.length === 0) parts.push("There are none.");
      else {
        parts.push(`${plural(cs.length, "candidate")} (${models.join(", ")})`);
        const bits: string[] = [];
        if (lazy) bits.push(`${fmtInt(kept.length)} to be rated once one of them is free`);
        else if (kept.length > 0) {
          bits.push(`${fmtInt(usable.length)} usable`);
          if (bad.length) bits.push(`${fmtInt(bad.length)} break a hard rule (${[...new Set(bad.map((c) => blockedName(c.blocked)))].join(", ")})`);
        }
        if (pruned) bits.push(`${fmtInt(pruned)} dropped for costing far more than the best`);
        if (blocked) bits.push(`${blocked === cs.length ? "all" : fmtInt(blocked)} blocked by labels already placed`);
        parts.push(`: ${bits.join(", ")}.`);
      }
      if (e.skipped > 0) {
        parts.push(` ${plural(e.skipped, "more place")} would cover a mark${during ? " or a placed label" : ""} and ${e.skipped === 1 ? "was" : "were"} skipped.`);
      }
      if (best >= 0 && !lazy) parts.push(` The cheapest is ${esc(where(ex, best))} at ${fmtCost(tr.candidates[best]!.cost)}.`);
      return { title: during ? `More candidates: ${esc(tr.items[e.item]!.text)}` : `Candidates of ${esc(tr.items[e.item]!.text)}`, html: `<p>${parts.join("")}</p>` };
    }
    case "crowded":
      return {
        title: "Crowded: leaders for all",
        html: `<p>${fmtInt(e.lacking)} of ${fmtInt(e.total)} items have no free place beside their mark. That is more than the preset allows, so all items get candidates on leaders.</p>`,
      };
    case "band": {
      const b = ex.bandOf[e.items[0]!]! + 1;
      return {
        title: `Band ${b} of ${ex.bands}`,
        html:
          `<p>${ex.bands > 1 ? `The next ${plural(e.items.length, "item")} of equal priority` : `All ${plural(e.items.length, "item")} have the same priority and`} form a band: ${names(ex, e.items, 8)}.</p>` +
          (ex.bands > 1
            ? `<p>The most important band comes first, so no less important label can take a place that these items need.</p>`
            : `<p>Within a band, the hardest items are placed first.</p>`),
      };
    }
    case "pick": {
      const it = name(ex, e.item);
      if (e.pass === "ladder") {
        return {
          title: `Ladder: ${esc(tr.items[e.item]!.text)}`,
          html: `<p>${it} was deferred. The other items of its band are done, so now the <i>degradation ladder</i> tries, in this order: ${ladderList(ex)}.</p>`,
        };
      }
      if (e.pass === "ordered") return { title: `Next: ${esc(tr.items[e.item]!.text)}`, html: `<p>${it} is next in the order of priority.</p>` };
      const usable = ex.liveAt(e.item, 0).length;
      const out = usable - e.live;
      let html: string;
      if (e.live > 0) {
        html = `<p>${it} is next, as it has the fewest free candidates of the items still waiting in this band: ${fmtInt(e.live)}.${out > 0 ? ` Earlier labels have ruled out ${fmtInt(out)} more (crossed out).` : ""}</p>`;
      } else if (usable === 0) {
        html = `<p>${it} has no usable candidate beside its mark: each would cover another mark or leave the label area. Items with the fewest free candidates come first, so it is next, and is deferred.</p>`;
      } else {
        html = `<p>${it} has no free candidate left: earlier labels have ruled out all ${fmtInt(usable)} (crossed out). Items with the fewest free candidates come first, so it is next, and is deferred.</p>`;
      }
      return { title: `Next: ${esc(tr.items[e.item]!.text)}`, html };
    }
    case "score": {
      if (e.options.length === 0 || e.chosen === null) {
        return { title: "No free candidate", html: `<p>Every candidate of ${name(ex, e.item)} is in conflict with a placed label.</p>` };
      }
      const ch = e.options.find((o) => o.cand === e.chosen)!;
      const total = ch.cost + ch.dynamic + (ch.lookahead ?? 0);
      const contenders = e.options.filter((o) => o.lookahead !== null);
      const la = contenders.length > 0;
      let html = `<p>${e.options.length === 1 ? "The free candidate" : `Each of the ${fmtInt(e.options.length)} free candidates`} has a <i>static</i> cost, for what it covers, its distance, its position and its leader, and a cost for the labels already placed.</p>`;
      html += la
        ? `<p>The cheapest (here ${contenders.length === 1 ? "one" : fmtInt(contenders.length)}) also ${contenders.length === 1 ? "gets" : "get"} a <i>lookahead</i> cost, for the share of candidates ${contenders.length === 1 ? "it" : "each"} would take from the items still waiting. The lowest total wins: ${esc(where(ex, e.chosen))}, ${fmtCost(ch.cost)} + ${fmtCost(ch.dynamic)} + ${fmtCost(ch.lookahead)} = <b>${fmtCost(total)}</b>.</p>`
        : `<p>The cheapest wins: ${esc(where(ex, e.chosen))}, ${fmtCost(ch.cost)} + ${fmtCost(ch.dynamic)} = <b>${fmtCost(total)}</b>.</p>`;
      const cheapest = (la ? contenders : e.options).reduce((a, b) => (a.cost + a.dynamic <= b.cost + b.dynamic ? a : b));
      if (la && cheapest.cand !== e.chosen) {
        html += `<p>${esc(where(ex, cheapest.cand))} is cheaper by itself (${fmtCost(cheapest.cost + cheapest.dynamic)}) but would take more from the items still waiting (${fmtCost(cheapest.lookahead)}).</p>`;
      }
      if (e.last) html += `<p>But every free candidate covers the mark of a less important item, which would then have no label. ${name(ex, e.item)} takes one only if the ladder finds no other place.</p>`;
      return { title: `Scoring ${esc(tr.items[e.item]!.text)}`, html };
    }
    case "place": {
      const c = tr.candidates[e.cand]!;
      const v = tr.items[e.item]!.variants[c.variant]!;
      const items = new Set(e.killed.map((x) => tr.candidates[x]!.item));
      let html = `<p>${name(ex, e.item)} is placed ${esc(whereLong(ex, e.cand))}`;
      if (v.level > 0) html += `, as “${esc(candText(tr, e.cand))}” (${esc(v.steps.join(", "))})`;
      html += ".</p>";
      if (e.last) html += `<p>It covers the mark of a less important item, for want of another place. That item stays without a label.</p>`;
      html +=
        e.killed.length > 0
          ? `<p>The label rules out ${plural(e.killed.length, "candidate")} of ${plural(items.size, "waiting item")} (crossed out): ${names(ex, [...items])}.</p>`
          : `<p>It takes nothing from the items still waiting.</p>`;
      return { title: `Placed: ${esc(candText(tr, e.cand))}`, html };
    }
    case "defer":
      return {
        title: `Deferred: ${esc(tr.items[e.item]!.text)}`,
        html: `<p>${name(ex, e.item)} waits until the other items of its band have their labels. Then the <i>degradation ladder</i> gives it more candidates.</p>`,
      };
    case "ladder": {
      const what = stepText(e.step);
      const fresh = e.cands.length;
      // the candidates the step generated, before the placed labels filtered them
      const prev = ex.event(k - 1);
      const gen = prev.type === "generate" && prev.item === e.item && prev.level > 0 ? prev : null;
      let none: string;
      if (fresh > 0) none = "None of them is free";
      else if (gen && gen.cands.length > 0) none = `Labels already placed block all ${plural(gen.cands.length, "candidate")} it made`;
      else none = EMPTY_STEP[e.step.split(":")[0]!] ?? "Nothing new to try";
      return {
        title: `Ladder step: ${esc(e.step)}`,
        html:
          `<p>Step <i>${esc(e.step)}</i> tries ${what}${fresh > 0 ? `: ${plural(fresh, "new candidate")}` : ""}.</p>` +
          (e.chosen !== null
            ? `<p>The cheapest free one is ${esc(where(ex, e.chosen))}${tr.candidates[e.chosen]!.cost !== null ? ` (cost ${fmtCost(tr.candidates[e.chosen]!.cost)}, including the penalty of the step)` : ""}.${e.last ? " It covers the mark of a less important item, so the next step is tried first." : ""}</p>`
            : `<p>${none}: on to the next step.</p>`),
      };
    }
    case "omit":
      return {
        title: `No label: ${esc(tr.items[e.item]!.text)}`,
        html: `<p>${name(ex, e.item)} gets no label for now: ${REASONS[e.reason] ?? esc(e.reason)}. A later pass may still find it a place.</p>`,
      };
    case "round":
      return {
        title: e.depth === 0 ? "A round without moving others" : `A round with moves ${plural(e.depth, "level")} deep`,
        html: `<p>The search visits every item once, in the order of priority, except those near which nothing has changed since their last visit. ${ROUND_TEXT[e.depth] ?? ""}</p><p class="sub">Total cost ${fmtCost(e.cost)}</p>`,
      };
    case "visit":
      return narrateVisit(ex, k, e);
    case "pass":
      return narratePass(ex, e);
    case "verify": {
      const placed = ex.placementAt(k).filter((c) => c >= 0).length;
      const ok = e.violations === 0 && e.crossings === 0 && e.inversions === 0;
      return {
        title: ok ? "Verified" : "Verified, with repairs",
        html:
          `<p>Every hard rule is checked again on the final placement: <b>${fmtInt(e.violations)}</b> violations, <b>${fmtInt(e.crossings)}</b> crossing leaders, <b>${fmtInt(e.inversions)}</b> priority inversions.</p>` +
          `<p>${fmtInt(placed)} of ${plural(n, "item")} labeled; total cost ${fmtCost(ex.result.stats.total_cost)}.${placed < n ? " Hover over an item without a label to see why." : ""}</p>`,
      };
    }
  }
}

/** Why a ladder step made no candidates at all. */
const EMPTY_STEP: Record<string, string> = {
  alternatives: "The label has no alternative text",
  wrap: "The text cannot be wrapped into a narrower label",
  truncate: "The label may not be truncated",
  distant: "Its candidates on leaders exist already, and none of them is free",
  boundary: "Its candidates at the edge exist already, and none of them is free",
  shrink: "The font cannot shrink further",
};

/** The ladder step whose candidates the `generate` event `k` of `item` made (the next ladder event of the item). */
function stepOfLevel(ex: Explained, k: number, item: number): string | null {
  for (let t = k + 1; t < ex.length; t++) {
    const e = ex.event(t);
    if (e.type === "ladder" && e.item === item) return e.step;
    if (e.type === "pick" || e.type === "phase") return null;
  }
  return null;
}

function blockedName(b: string | null): string {
  switch (b) {
    case "canvas_edge":
      return "outside the label area";
    case "items":
      return "over a mark";
    case null:
      return "hard rule";
    default:
      return `over ${b}`;
  }
}

function ladderList(ex: Explained): string {
  const steps: string[] = [];
  for (const e of ex.trace.events) if (e.type === "ladder" && !steps.includes(e.step)) steps.push(e.step);
  return steps.length ? steps.map((s) => `<i>${esc(s)}</i>`).join(", ") : "its steps";
}

function phaseIntro(ex: Explained, k: number, phase: string): Narration {
  const tr = ex.trace;
  const n = tr.items.length;
  const g = ex.groupAt(k);
  let end = k + 1;
  while (end < g.end && tr.events[end]!.type !== "phase") end++;
  const events = tr.events.slice(k, end);
  // (the search and what follows it can run twice)
  const before = (name: string): boolean => tr.events.slice(g.start, k).some((e) => e.type === "phase" && e.phase === name);
  switch (phase) {
    case "prepare": {
      const sizes = new Array<number>(ex.bands).fill(0);
      for (const b of ex.bandOf) sizes[b]! += 1;
      return {
        title: "The problem",
        html:
          `<p>There ${n === 1 ? "is" : "are"} ${plural(n, "item")} to label. First, the engine measures every label.</p>` +
          `<p>Then it ranks the items by priority. Items of equal priority form a <i>band</i>. ${ex.bands === 1 ? "Here, all items form one band." : `Here, there are ${ex.bands} bands of ${sizes.map(fmtInt).join(", ")} items, the most important first (see the colors of the marks).`}</p>`,
      };
    }
    case "candidates":
      return {
        title: "Candidate positions",
        html: `<p>For every label, the engine makes a list of <i>candidates</i>: places beside the mark, inside an area, or away from the mark on a leader. Each has a cost, for the obstacles it covers, its distance from the mark, its position and its leader.</p><p>Candidates that break a hard rule, such as covering a mark, cannot be used.</p>`,
      };
    case "greedy":
      return {
        title: "Greedy placement",
        html: `<p>Items are placed one at a time, the most important band first. Within a band, the item with the fewest free candidates goes first. It takes the cheapest one, where the cost includes what this takes from the items still waiting.</p><p>An item without a free candidate waits for the <i>degradation ladder</i>: shorter texts, more lines, leaders, a smaller font. If nothing helps, its label is omitted.</p>`,
      };
    case "local":
      return {
        title: before("local") ? "Local search, once more" : "Local search",
        html: before("local")
          ? "<p>The columns and repairs can open new places, so the search runs once more with the rest of its budget.</p>"
          : "<p>An early label may stand in the only place that a later one has. So the search now visits the items one by one. A label moves to a cheaper place if there is one. An item without a label gets one if the labels in the way can <i>move aside</i>, which may make others move in turn.</p><p>Every move lowers the cost or adds a label, and a label gives way only to a more important one. Nothing is random: the same problem always gives the same picture.</p>",
      };
    case "fan":
      // (the columns of a side that stand in a row are joined at the end)
      if (events.some((e) => e.type === "pass" && (e.what === "row" || e.what === "join"))) {
        return {
          title: "Fan columns in a row",
          html: "<p>Each crowd got its column as far out as its own leaders need. Columns that stand close together beside the same marks now become one, so that their labels share a line. A column also takes in the labels that found a place with a leader beside it.</p>",
        };
      }
      return {
        title: "Fan labels",
        html: `<p>Where marks crowd and labels are missing, the labels of the crowd can go into a column beside it, on leaders that fan out.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No crowd needed a column here.</p>"}`,
      };
    case "boundary":
      return {
        title: "Boundary columns",
        html: `<p>Each column of labels at the edge of the canvas is stacked anew, and items without a label join it if there is room.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No boundary labels in this problem.</p>"}`,
      };
    case "repair":
      return {
        title: "Priority repair",
        html: `<p>An item without a label takes a place that only less important labels hold. So no label is missing because of a less important one.</p>${events.some((e) => e.type === "pass") ? "" : "<p>Nothing to repair.</p>"}`,
      };
    case "align":
      return {
        title: "Neighboring leaders",
        html: `<p>So far, every leader was chosen on its own, so neighbors may point in different directions. Now labels move to where their leader matches those next to it in direction and length, and where the labels line up.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No label moved.</p>"}`,
      };
    case "verify":
      return { title: "Verification", html: "<p>A last pass checks the result.</p>" };
    default:
      return { title: phase, html: "" };
  }
}

/** What a round of the search may do, by the depth of its moves. */
const ROUND_TEXT: Record<number, string> = {
  0: "In the first round, an item only takes a free place.",
  1: "Now up to two labels in the way of a place may move to free places of their own.",
  2: "Now labels that move aside may make others move in turn, and crowded items look at all their places, also at expensive ones.",
  3: "Now moves may go three levels deep. The search ends when such a round changes nothing.",
};

function narrateVisit(ex: Explained, k: number, e: Visit): Narration {
  const nm = name(ex, e.item);
  const before = ex.placementAt(k - 1).slice();
  const from = before[e.item]!;
  const moved = e.changes.filter(([i, c]) => i !== e.item && c >= 0 && before[i]! >= 0).map(([i]) => i);
  const removed = e.changes.filter(([i, c]) => i !== e.item && c < 0).map(([i]) => i);
  const to = e.changes.find(([i]) => i === e.item)?.[1] ?? -1;
  let html: string;
  if (to < 0) {
    html =
      from >= 0
        ? `<p>${nm} finds no cheaper place than ${esc(where(ex, from))} in this round, and stays.</p>`
        : `<p>${nm} has no label, and this round cannot free a place for it.</p>`;
  } else {
    html =
      from >= 0
        ? `<p>${nm} moves from ${esc(where(ex, from))} to ${esc(where(ex, to))}.`
        : `<p>${nm} had no label and now has one, ${esc(where(ex, to))}.`;
    if (moved.length) html += ` ${names(ex, moved)} ${moved.length === 1 ? "moves" : "move"} aside to make room.`;
    if (removed.length) html += ` ${names(ex, removed)}, less important, ${removed.length === 1 ? "gives" : "give"} way.`;
    html += "</p>";
    const d = `${e.delta < 0 ? "−" : "+"}${fmtCost(Math.abs(e.delta))}`;
    html += from >= 0 ? `<p>The cost changes by <b>${d}</b> in all.</p>` : `<p>The cost changes by ${d}: one more label is worth more than any cost.</p>`;
  }
  const verb = to < 0 ? (from >= 0 ? "stays" : "still without a label") : from >= 0 ? "moves" : "gets a label";
  return {
    title: `${esc(ex.trace.items[e.item]!.text)} ${verb}`,
    html: `${html}<p class="sub">Total cost ${fmtCost(e.cost)} · ${plural(e.steps, "place")} looked at</p>`,
  };
}

function narratePass(ex: Explained, e: Extract<TraceEvent, { type: "pass" }>): Narration {
  switch (e.what) {
    case "fan":
      return {
        title: e.kept ? "A fan column" : "A fan column, undone",
        html: e.kept
          ? `<p>The labels of ${names(ex, e.items)} go into a column, on leaders that fan out. More of them have a label now.</p>`
          : `<p>A column for ${names(ex, e.items)} was tried and undone: a less important label would have kept out a more important one.</p>`,
      };
    case "row":
      return {
        title: e.kept ? "Columns joined" : "Columns joined, undone",
        html: e.kept
          ? `<p>The columns of ${names(ex, e.items)} stand in a row. They become one column, so that their labels share a line.</p>`
          : `<p>One column for ${names(ex, e.items)} was tried and undone: a less important label would have kept out a more important one.</p>`,
      };
    case "join":
      return {
        title: e.kept ? "A column takes labels in" : "A column takes labels in, undone",
        html: e.kept
          ? `<p>Labels with a leader stand in a row with a column. They join it: the labels of ${names(ex, e.items)} share a line now.</p>`
          : `<p>One column for ${names(ex, e.items)} was tried and undone: a less important label would have kept out a more important one.</p>`,
      };
    case "boundary":
      return { title: "Column restacked", html: `<p>The labels of ${names(ex, e.items)} are laid out together as one margin column.</p>` };
    case "straighten":
      return { title: "Column straightened", html: `<p>The margin column cannot be laid out as a whole: ${names(ex, e.items)} move onto its line one by one.</p>` };
    case "fill":
      return { title: "Column filled", html: `<p>${names(ex, e.items)} had no label and ${e.items.length === 1 ? "joins" : "join"} the column.</p>` };
    case "repair": {
      const got = e.changes.filter(([, c]) => c >= 0).map(([i]) => i);
      const gave = e.changes.filter(([, c]) => c < 0).map(([i]) => i);
      return {
        title: "Priority repaired",
        html: `<p>${names(ex, got)} ${got.length === 1 ? "takes a place" : "take places"} that only less important labels held${gave.length ? ` (${names(ex, gave)}, whose turn comes again)` : ""}.</p>`,
      };
    }
    case "align":
      return { title: "Leader matched to its neighbors", html: `<p>${name(ex, e.items[0]!)} moves to where its leader matches those next to it.</p>` };
    default:
      return { title: e.what, html: "" };
  }
}
