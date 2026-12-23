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
  truncate: "the text truncated",
  distant: "positions away from the mark, with a leader",
  boundary: "positions in the canvas margins, with a leader",
  evict_lower: "removing labels of strictly less important items that are in the way",
  omit: "giving up",
};

function stepText(step: string): string {
  if (step.startsWith("shrink:")) return `the font scaled by ${step.slice(7)}`;
  return STEP_TEXT[step] ?? step;
}

const REASONS: Record<string, string> = {
  omitted_by_priority: "every position it could take is held by labels at least as important",
  no_feasible_candidate: "none of its candidates satisfies the hard rules",
  budget_exhausted: "the time guard stopped the greedy pass",
  keep_with: "its keep_with set could not be placed together",
  grouped: "a group label covers it",
  outside: "it lies beyond the window's working extent: a mark only",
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
      const pruned = cs.filter((c) => c.fate === "pruned" || c.fate === "k_distant").length;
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
            ? `${name(ex, e.item)} gets its distant candidates now, on demand: nothing beside its mark is cheaper than a leader could be. `
            : `New candidates for ${name(ex, e.item)} from ladder step ${e.level}${step ? ` (<i>${esc(step)}</i>)` : ""}. `,
        );
      }
      if (cs.length === 0) parts.push("None came out of it.");
      else {
        parts.push(`${plural(cs.length, "candidate")} (${models.join(", ")})`);
        const bits: string[] = [];
        if (lazy) bits.push(`${fmtInt(kept.length)} to be evaluated once one of them is free`);
        else if (kept.length > 0) {
          bits.push(`${fmtInt(usable.length)} usable`);
          if (bad.length) bits.push(`${fmtInt(bad.length)} break a hard rule (${[...new Set(bad.map((c) => blockedName(c.blocked)))].join(", ")})`);
        }
        if (pruned) bits.push(`${fmtInt(pruned)} dropped for costing far more than the best`);
        if (blocked) bits.push(`${blocked === cs.length ? "all" : fmtInt(blocked)} blocked by labels already placed`);
        parts.push(`: ${bits.join(", ")}.`);
      }
      if (e.skipped > 0) {
        parts.push(` ${plural(e.skipped, "more position")} would cover a mark${during ? " or a placed label" : ""}: the occupancy grid ruled ${e.skipped === 1 ? "it" : "them"} out before building ${e.skipped === 1 ? "it" : "them"}.`);
      }
      if (best >= 0 && !lazy) parts.push(` The cheapest is ${esc(where(ex, best))} at ${fmtCost(tr.candidates[best]!.cost)}.`);
      return { title: during ? `More candidates: ${esc(tr.items[e.item]!.text)}` : `Candidates of ${esc(tr.items[e.item]!.text)}`, html: `<p>${parts.join("")}</p>` };
    }
    case "crowded":
      return {
        title: "Crowded: distant labels on",
        html: `<p>${fmtInt(e.lacking)} of ${fmtInt(e.total)} items have no free position beside their mark — more than the preset allows — so distant candidates with leaders are added for everyone.</p>`,
      };
    case "band": {
      const b = ex.bandOf[e.items[0]!]! + 1;
      return {
        title: `Band ${b} of ${ex.bands}`,
        html:
          `<p>${ex.bands > 1 ? `The next ${plural(e.items.length, "item")} of equal priority` : `All ${plural(e.items.length, "item")} have the same priority and`} form a band: ${names(ex, e.items, 8)}.</p>` +
          (ex.bands > 1
            ? `<p>Bands go in priority order, so no label of a less important item exists yet: it cannot take a place a more important one needs.</p>`
            : `<p>Inside a band the order is free: the greedy pass uses that to place the hardest items first.</p>`),
      };
    }
    case "pick": {
      const it = name(ex, e.item);
      if (e.pass === "ladder") {
        return {
          title: `Ladder: ${esc(tr.items[e.item]!.text)}`,
          html: `<p>${it} found no free position at its own size and was deferred. Now that the band's other items are placed, the <i>degradation ladder</i> tries, in order: ${ladderList(ex)}.</p>`,
        };
      }
      if (e.pass === "ordered") return { title: `Next: ${esc(tr.items[e.item]!.text)}`, html: `<p>${it} is next in priority order.</p>` };
      const usable = ex.liveAt(e.item, 0).length;
      const out = usable - e.live;
      let html: string;
      if (e.live > 0) {
        html = `<p>${it} has ${plural(e.live, "free candidate")} left — the fewest of the items still waiting in this band, so it goes first (<i>most constrained first</i>).${out > 0 ? ` Labels placed earlier have ruled out ${fmtInt(out)} more (crossed out).` : ""}</p>`;
      } else if (usable === 0) {
        html = `<p>${it} has no usable candidate beside its mark at all: each one would cover another mark or leave the label area. Items with the fewest free candidates go first, so it is taken now — and deferred.</p>`;
      } else {
        html = `<p>${it} has no free candidate left: the labels placed so far have ruled out all ${fmtInt(usable)} (crossed out). Items with the fewest free candidates go first, so it is taken now — and deferred.</p>`;
      }
      return { title: `Next: ${esc(tr.items[e.item]!.text)}`, html };
    }
    case "score": {
      if (e.options.length === 0 || e.chosen === null) {
        return { title: "No free candidate", html: `<p>None of ${name(ex, e.item)}'s candidates at its own size is free of the labels placed so far.</p>` };
      }
      const ch = e.options.find((o) => o.cand === e.chosen)!;
      const total = ch.cost + ch.dynamic + (ch.lookahead ?? 0);
      const contenders = e.options.filter((o) => o.lookahead !== null);
      const la = contenders.length > 0;
      let html = `<p>${plural(e.options.length, "free candidate")}, each with its <i>static</i> cost (what it covers, its distance and position rank, its leader) and its cost against the labels already placed.</p>`;
      html += la
        ? `<p>The cheapest also get a <i>lookahead</i> cost — the share of candidates each would take from items still waiting — in order of cost, up to eight, until the next one costs more by itself than the best total so far (it could not win): here ${contenders.length === 1 ? "one" : fmtInt(contenders.length)}. The lowest total wins: ${esc(where(ex, e.chosen))}, ${fmtCost(ch.cost)} + ${fmtCost(ch.dynamic)} + ${fmtCost(ch.lookahead)} = <b>${fmtCost(total)}</b>.</p>`
        : `<p>The cheapest wins: ${esc(where(ex, e.chosen))}, ${fmtCost(ch.cost)} + ${fmtCost(ch.dynamic)} = <b>${fmtCost(total)}</b>.</p>`;
      const cheapest = (la ? contenders : e.options).reduce((a, b) => (a.cost + a.dynamic <= b.cost + b.dynamic ? a : b));
      if (la && cheapest.cand !== e.chosen) {
        html += `<p>${esc(where(ex, cheapest.cand))} is cheaper by itself (${fmtCost(cheapest.cost + cheapest.dynamic)}) but would take more from waiting items (${fmtCost(cheapest.lookahead)}): the lookahead tips the choice.</p>`;
      }
      return { title: `Scoring ${esc(tr.items[e.item]!.text)}`, html };
    }
    case "place": {
      const c = tr.candidates[e.cand]!;
      const v = tr.items[e.item]!.variants[c.variant]!;
      const items = new Set(e.killed.map((x) => tr.candidates[x]!.item));
      let html = `<p>${name(ex, e.item)} is placed ${esc(whereLong(ex, e.cand))}`;
      if (v.level > 0) html += `, as “${esc(candText(tr, e.cand))}” (${esc(v.steps.join(", "))})`;
      html += ".</p>";
      html +=
        e.killed.length > 0
          ? `<p>The label rules out ${plural(e.killed.length, "candidate")} of ${plural(items.size, "waiting item")} (crossed out): ${names(ex, [...items])} now ${items.size === 1 ? "has" : "have"} fewer choices.</p>`
          : `<p>It takes nothing away from items still waiting.</p>`;
      return { title: `Placed: ${esc(candText(tr, e.cand))}`, html };
    }
    case "defer":
      return {
        title: `Deferred: ${esc(tr.items[e.item]!.text)}`,
        html: `<p>No candidate of ${name(ex, e.item)} at its own size is free. It waits for the <i>ladder pass</i> at the end of its band, when the band's other items have their labels.</p>`,
      };
    case "ladder": {
      const it = name(ex, e.item);
      const what = stepText(e.step);
      if (e.step === "evict_lower") {
        return {
          title: `Ladder step: evict_lower`,
          html: e.chosen !== null ? `<p>${it} takes ${esc(where(ex, e.chosen))} by removing less important labels from it.</p>` : `<p>No position of ${it} is held only by less important labels.</p>`,
        };
      }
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
            ? `<p>The cheapest free one is ${esc(where(ex, e.chosen))}${tr.candidates[e.chosen]!.cost !== null ? ` (cost ${fmtCost(tr.candidates[e.chosen]!.cost)}, including the penalty of the step)` : ""}.</p>`
            : `<p>${none}: on to the next step.</p>`),
      };
    }
    case "evict":
      return {
        title: "Eviction",
        html: `<p>${names(ex, e.evicted)} ${e.evicted.length === 1 ? "is" : "are"} less important than ${name(ex, e.item)} and ${e.evicted.length === 1 ? "loses its label" : "lose their labels"}; they go back into the queue of their band.</p>`,
      };
    case "omit":
      return {
        title: `No label: ${esc(tr.items[e.item]!.text)}`,
        html: `<p>${name(ex, e.item)} gets no label for now: ${REASONS[e.reason] ?? esc(e.reason)}. The result reports why, and later passes may still find it a place.</p>`,
      };
    case "round":
      return {
        title: e.depth === 0 ? "A round without moving others" : `A round with moves ${plural(e.depth, "level")} deep`,
        html: `<p>The search visits every item once, in priority order. ${ROUND_TEXT[e.depth] ?? ""} Items near which nothing changed since their last visit are skipped.</p><p class="sub">Total cost ${fmtCost(e.cost)}</p>`,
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
          `<p>Every hard rule is checked again, exactly, against the final placement: <b>${fmtInt(e.violations)}</b> violations, <b>${fmtInt(e.crossings)}</b> crossing leaders, <b>${fmtInt(e.inversions)}</b> priority inversions.</p>` +
          `<p>${fmtInt(placed)} of ${plural(n, "item")} labeled; total cost ${fmtCost(ex.result.stats.total_cost)}.${placed < n ? " Hover an item without a label to see why." : ""}</p>`,
      };
    }
  }
}

/** Why a ladder step made no candidates at all. */
const EMPTY_STEP: Record<string, string> = {
  alternatives: "The label has no alternative text",
  wrap: "The text cannot be wrapped into a narrower label",
  truncate: "The label may not be truncated",
  distant: "Its distant candidates exist already, and none of them is free",
  boundary: "Its boundary candidates exist already, and none of them is free",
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
  const again = tr.events.slice(g.start, k).some((e) => e.type === "phase" && e.phase === phase);
  switch (phase) {
    case "prepare": {
      const sizes = new Array<number>(ex.bands).fill(0);
      for (const b of ex.bandOf) sizes[b]! += 1;
      return {
        title: "The problem",
        html:
          `<p>${plural(n, "item")} to label. The engine first measures every label with its font and resolves each item's mark and options.</p>` +
          `<p>Then it ranks the items by priority. Items of equal priority form a <i>band</i>; ${ex.bands === 1 ? "here all items form one band." : `here ${ex.bands} bands of ${sizes.map(fmtInt).join(", ")} items, most important first (the marks' colors).`}</p>`,
      };
    }
    case "candidates":
      return {
        title: "Candidate positions",
        html: `<p>The engine does not push labels around. It generates <i>candidate</i> positions for each label — beside the mark, slid along it, inside an area, or away on a leader — and computes what each would cost: the marks and obstacles it covers, its distance from the mark, how good its position is, the leader it needs.</p><p>Candidates that break a hard rule by themselves (off the canvas, over a mark) cannot be used.</p>`,
      };
    case "greedy":
      return {
        title: "Greedy placement",
        html: `<p>Items are placed one at a time, band by band in priority order. Within a band the most constrained item goes first: the one with the fewest free candidates left. It takes its cheapest free candidate — counting what that would take away from the items still waiting.</p><p>An item with nothing free waits for the <i>ladder</i>: shorter texts, wrapping, leaders, eviction of less important labels, a smaller font — or no label.</p>`,
      };
    case "local":
      return {
        title: again ? "Local search, once more" : "Local search",
        html: again
          ? "<p>The columns and repairs changed the placement, which can open new places: the search runs once more, with what is left of its budget.</p>"
          : "<p>The greedy result is good but short-sighted: an early label may sit where a later one has its only place. The search visits the items one by one. A label moves to a cheaper place; an item without a label takes one where the labels in the way can <i>move aside</i>, which can make others move in turn.</p><p>Every move lowers the cost or adds a label. None breaks a hard rule, and a label is given up only for a more important one. There are no random numbers: the same problem always gives the same picture.</p>",
      };
    case "fan":
      return {
        title: "Fan labels",
        html: `<p>Where anchors crowd and items are left without a label, the crowd's labels can be stacked in a column beside it, each with a leader fanning out of the crowd. ${again ? "The search may have left such a crowd" : "This comes before the search, which would look in vain for room there"}.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No crowd needed a column here.</p>"}`,
      };
    case "boundary":
      return {
        title: "Boundary columns",
        html: `<p>${again ? "Once more: labels" : "Labels"} in columns in the canvas margins are restacked jointly, and items still without a label join a column where it stays feasible.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No boundary labels in this problem.</p>"}`,
      };
    case "repair":
      return {
        title: "Priority repair",
        html: `<p>An item without a label that could take a position held only by less important labels takes it, so that no label is missing in favour of a less important one.</p>${events.some((e) => e.type === "pass") ? "" : "<p>Nothing to repair.</p>"}`,
      };
    case "align":
      return {
        title: "Neighbouring leaders",
        html: `<p>So far every label was priced on its own, and the leaders of neighbours can point anywhere. Labels with leaders now move once more, to where their leader has more in common with those next to it: direction, length, and the line on which the labels begin or end.</p>${events.some((e) => e.type === "pass") ? "" : "<p>No label moved.</p>"}`,
      };
    case "verify":
      return { title: "Verification", html: "<p>Finally, an independent pass checks the result.</p>" };
    default:
      return { title: phase, html: "" };
  }
}

/** What a round of the search may do, by the depth of its moves. */
const ROUND_TEXT: Record<number, string> = {
  0: "In this first one an item only takes a place that is free.",
  1: "Now up to two labels in the way of a place may move to free places of their own.",
  2: "Labels that move aside may now make others move in turn, and crowded items look at all their places, those too expensive or blocked before included.",
  3: "Moves may now nest three levels deep. The search ends when such a round changes nothing.",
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
        ? `<p>${nm} looks for a cheaper place than ${esc(where(ex, from))}: there is none, not even with others moving aside as far as this round allows. It stays.</p>`
        : `<p>${nm} has no label, and none of its places can be cleared as far as this round allows.</p>`;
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
          ? `<p>The crowd of ${names(ex, e.items)} gets a column of labels with fanning leaders: it labels more items than before.</p>`
          : `<p>A column for ${names(ex, e.items)} was tried and undone: it would let a less important label keep a more important one out.</p>`,
      };
    case "boundary":
      return { title: "Column restacked", html: `<p>The margin column of ${names(ex, e.items)} is stacked again jointly, at a lower cost.</p>` };
    case "fill":
      return { title: "Column filled", html: `<p>An item without a label joins the margin column: ${names(ex, e.items)}.</p>` };
    case "repair":
      return {
        title: "Priority repaired",
        html: `<p>${name(ex, e.items[0]!)} takes a position held only by less important labels${e.items.length > 1 ? ` (${names(ex, e.items.slice(1))}, tried again in their turn)` : ""}.</p>`,
      };
    case "align":
      return { title: "Leader matched to its neighbours", html: `<p>${name(ex, e.items[0]!)} moves to where its leader goes better with those next to it.</p>` };
    default:
      return { title: e.what, html: "" };
  }
}
