//! Local search (spec §10.2): placed labels move to cheaper places, and items without a
//! label get one where the labels in the way can move aside.
//!
//! Invariants: hard feasibility always holds; no item loses its label, except one less
//! important item for a more important one; every other change lowers the cost. No random
//! numbers: the result depends on the problem and the step budget alone.

use super::state::pair_conflict;
use super::{Reason, Solve};
use crate::candidates::Kind;
use crate::geom::Rect;
use crate::model::opts::Omission;
use crate::obstacles::{AvoidW, Dynamic};

/// Steps (places looked at) per millisecond of `time_budget_ms` (Rust). The TypeScript
/// implementation uses 4,000 with its 2.5× larger default budget, so both take the same
/// number of steps.
pub const STEPS_PER_MS: f64 = 10_000.0;

/// Steps of one visit of an item, and of all its visits.
const VISIT_STEPS: u64 = 5_000;
const ITEM_STEPS: u64 = 10_000;
/// Steps of a visit's attempts that remove a label.
const REMOVE_STEPS: u64 = 2_000;
/// With `prefix` omission an item without a label may take this many times as many of each:
/// every later label depends on it.
const PREFIX_SHARE: u64 = 10;

/// Steps charged for generating all places of an item (about the time they take).
const COMPLETE_STEPS: u64 = 1_000;

/// The first round, by its depth, in which items get all their places.
const COMPLETE_DEPTH: u32 = 2;

/// Labels in the way of a place that may move aside, and how deep such moves nest.
const BLOCKERS: usize = 2;
const DEPTH: u32 = 3;
/// Labels in the way in an attempt that may remove some: those of a lower tier than the
/// item visited do not count among the [`BLOCKERS`].
const WAY: usize = 8;
/// The nesting of an attempt that may remove a label.
const REMOVE_DEPTH: u32 = 2;

/// Rounds over the items: they end sooner, once a round changes nothing.
const ROUNDS: u32 = 20;

/// The cost of removing a label, before its gain: above that of any move.
const REMOVAL: f64 = 1e6;

/// Pairs of places whose conflict the search remembers: 2 to the power of this.
const PAIR_BITS: u32 = 12;

/// Total cost of item `i` at candidate `c` given the other placed labels.
fn item_cost(s: &mut Solve, i: usize, c: u32) -> f64 {
    let d = s.dynamic_cost(i, c);
    s.cands[c as usize].cost + d
}

/// A place an item may take, with what rejects it: most places looked at never load their
/// candidate.
struct Place {
    /// Its static cost, and that of the marks of less important items it covers.
    cost: f64,
    cand: u32,
    leader: bool,
    /// Where a change of the placement can change the labels in its way.
    area: Rect,
    /// The labels in its way, as of a number of `changes` ([`NEVER`]: not known yet).
    seen: u32,
    way: Vec<u32>,
}

const NEVER: u32 = u32::MAX;

/// What becomes of a label in an attempt.
#[derive(Clone, Copy, PartialEq)]
enum To {
    Undecided,
    Place(u32),
    Removed,
}

/// A label an attempt moves.
#[derive(Clone, Copy)]
struct Move {
    item: usize,
    to: To,
}

fn undecided(item: usize) -> Move {
    let to = To::Undecided;
    Move { item, to }
}

/// The labels an attempt moves, the item visited first.
type Chain = Vec<Move>;

struct Item {
    /// Its usable places, cheapest first (ties by candidate id), as of `listed` candidates.
    places: Vec<Place>,
    listed: usize,
    /// The costs of the places, and the items whose labels are in the way of each, by their
    /// number modulo 64, as of `seen` changes (0: none, or not known): most places looked at
    /// need no more.
    costs: Vec<f64>,
    ways: Vec<u64>,
    seen: usize,
    /// It has all its candidates ([`Solve::complete`]), and those of the whole ladder.
    complete: bool,
    laddered: bool,
    /// The area of all its places.
    area: Rect,
    /// The changes up to its last visit, when that found nothing, and the visit's depth.
    tried: Option<(usize, u32)>,
    /// Steps its visits took.
    steps: u64,
    /// Its label stays: that of a fan, which one move would break up.
    fixed: bool,
}

impl Item {
    /// Not visited, and its places not listed yet.
    const NEW: Item = Item {
        places: Vec::new(),
        listed: usize::MAX,
        costs: Vec::new(),
        ways: Vec::new(),
        seen: 0,
        complete: false,
        laddered: false,
        area: Rect::EMPTY,
        tried: None,
        steps: 0,
        fixed: false,
    };
}

pub struct Search {
    items: Vec<Item>,
    /// Where the placement changed, in order: the item whose label did, and the area of it.
    changes: Vec<(usize, Rect)>,
    /// Whether two places conflict (most pairs come together in many chains), at a hash of
    /// their candidates: the one, and twice the other plus the answer.
    pairs: Vec<(u32, u32)>,
    reach: f64,
    /// The rules between labels, with a soft one taken as hard: labels move aside for
    /// either. `soft`: whether one is soft.
    rules: Dynamic,
    soft: bool,
    steps_left: u64,
    /// Steps taken.
    pub steps: u64,
    rounds: u32,
    // the attempt under way: the item visited, its remaining steps, whether it may remove a
    // label, whether items get all their places, and the labels it moves
    root: usize,
    left: u64,
    remove: bool,
    all: bool,
    chain: Chain,
}

impl Search {
    /// A search with at most `steps` steps in all its runs.
    pub fn new(s: &Solve, steps: u64) -> Search {
        let mut rules = s.obs.dynamic;
        let mut soft = false;
        for rule in [
            &mut rules.label_labels,
            &mut rules.leader_labels,
            &mut rules.leader_leaders,
        ] {
            if matches!(rule, AvoidW::Soft(_)) {
                *rule = AvoidW::Hard;
                soft = true;
            }
        }
        let items: Vec<Item> = s
            .state
            .placed
            .iter()
            .map(|&c| Item {
                fixed: c.is_some_and(|c| s.cands[c as usize].kind == Kind::Fan),
                ..Item::NEW
            })
            .collect();
        Search {
            items,
            changes: Vec::new(),
            pairs: vec![(NEVER, 0); 1 << PAIR_BITS],
            rules,
            soft,
            reach: s.state.leader_reach(&rules) + s.state.margin_max() + 2.0 * crate::geom::EPS,
            steps_left: steps,
            steps: 0,
            rounds: 0,
            root: 0,
            left: 0,
            remove: false,
            all: false,
            chain: Vec::new(),
        }
    }

    /// Visit the items in total order, round by round, each allowing moves one level deeper
    /// than the last, until a round of the full depth changes nothing, or `deadline_ms`
    /// (0: without a clock).
    pub fn run(&mut self, s: &mut Solve, deadline_ms: f64) {
        let order = s.pri.order.clone();
        let prefix = s.model.omission == Omission::Prefix;
        for _ in 0..ROUNDS {
            let depth = DEPTH.min(self.rounds);
            let mut changed = false;
            // with `prefix` omission only the first item that ends the prefix gets a label
            let mut ended = false;
            s.env.progress("local", depth as f64 / (DEPTH + 1) as f64);
            for &i in &order {
                let placed = s.state.placed[i].is_some();
                if prefix && !placed && (ended || s.in_prefix(i)) {
                    continue;
                }
                let open = if placed {
                    !self.items[i].fixed
                } else {
                    s.pri.set_of[i].is_none()
                        && matches!(
                            s.reasons[i],
                            None | Some(Reason::OmittedByPriority)
                                | Some(Reason::NoFeasibleCandidate)
                        )
                };
                if open && !self.settled(s, i, depth) {
                    if deadline_ms > 0.0 && s.env.now_ms() > deadline_ms {
                        s.time_guard_hit = true;
                        return;
                    }
                    if self.steps_left == 0 || s.poll_cancel() {
                        return;
                    }
                    changed |= self.visit(s, i, depth);
                }
                ended |= prefix && s.state.placed[i].is_none();
            }
            self.rounds += 1;
            if !changed && depth == DEPTH {
                break;
            }
        }
    }

    /// Take in what the columns and the priority repair changed since the placement
    /// `before`: the next run looks there again, and leaves the labels in columns alone.
    pub fn follow(&mut self, s: &Solve, before: &[Option<u32>]) {
        for (i, &from) in before.iter().enumerate() {
            let now = s.state.placed[i];
            self.items[i].fixed = now.is_some_and(|c| s.cands[c as usize].kind.in_column());
            if now != from {
                self.note(s, i, from);
            }
        }
    }

    /// Record where the label of item `i` changed, from `from`: later visits look there
    /// again.
    fn note(&mut self, s: &Solve, i: usize, from: Option<u32>) {
        for c in [from, s.state.placed[i]].into_iter().flatten() {
            self.changes.push((i, s.cands[c as usize].bbox()));
        }
        self.changes.extend(s.state.mark_bbox(i).map(|r| (i, r)));
    }

    /// How many times the usual steps item `i` may take.
    fn share(s: &Solve, i: usize) -> u64 {
        if s.model.omission == Omission::Prefix && s.state.placed[i].is_none() {
            PREFIX_SHARE
        } else {
            1
        }
    }

    /// Whether a visit of item `i` would find nothing: nothing changed near its places
    /// since a visit as deep.
    fn settled(&self, s: &Solve, i: usize, depth: u32) -> bool {
        let it = &self.items[i];
        let still = |v: usize| !self.changes[v..].iter().any(|(_, r)| r.touches(&it.area));
        it.steps >= ITEM_STEPS * Self::share(s, i)
            || it.tried.is_some_and(|(v, d)| d >= depth && still(v))
    }

    /// Move the label of item `i` to a cheaper place, or give it one, with moves nested up
    /// to `depth`; whether it did.
    fn visit(&mut self, s: &mut Solve, i: usize, depth: u32) -> bool {
        self.root = i;
        self.all = depth >= COMPLETE_DEPTH;
        let found = if s.state.placed[i].is_some() {
            self.attempt(s, depth, -1e-9, false, None, VISIT_STEPS)
        } else {
            // a label is removed only when moves are not enough
            self.attempt(s, depth, f64::INFINITY, false, None, VISIT_STEPS)
                .or_else(|| {
                    let depth = depth.min(REMOVE_DEPTH);
                    self.attempt(s, depth, f64::INFINITY, true, None, REMOVE_STEPS)
                })
                .or_else(|| {
                    let last = self.last_label(s, i)?;
                    self.attempt(s, depth, f64::INFINITY, false, Some(last), VISIT_STEPS)
                })
        };
        if found.is_some_and(|chain| self.apply(s, &chain)) {
            return true;
        }
        self.items[i].tried = Some((self.changes.len(), depth));
        false
    }

    /// With a label budget (`priority.budget`), the least important label that may be removed
    /// for the more important item `i`, which takes its share of the budget.
    fn last_label(&self, s: &Solve, i: usize) -> Option<usize> {
        let free = |&b: &usize| !self.items[b].fixed && s.pri.set_of[b].is_none();
        let holders = s.budget_holders();
        let below = s.budget_below(i, &holders).iter();
        below.map(|&b| b as usize).find(free)
    }

    /// The cheapest way to place the item visited, below `limit`, with moves nested up to
    /// `depth` and at most `steps` steps; `out`: a label removed for it.
    fn attempt(
        &mut self,
        s: &mut Solve,
        depth: u32,
        limit: f64,
        remove: bool,
        out: Option<usize>,
        steps: u64,
    ) -> Option<Chain> {
        let (own, share) = (self.items[self.root].steps, Self::share(s, self.root));
        let most = (steps * share).min((ITEM_STEPS * share).saturating_sub(own));
        let most = most.min(self.steps_left);
        self.left = most;
        self.remove = remove;
        self.chain.clear();
        self.chain.push(undecided(self.root));
        let removed = out.map(|b| Move {
            item: b,
            to: To::Removed,
        });
        self.chain.extend(removed);
        let found = self.place(s, 0, limit, depth);
        let used = most - self.left;
        self.spend(used);
        self.items[self.root].steps += used;
        found.map(|(_, mut chain)| {
            chain.extend(removed);
            chain
        })
    }

    fn spend(&mut self, steps: u64) {
        let steps = steps.min(self.steps_left);
        self.steps += steps;
        self.steps_left -= steps;
    }

    /// The cheapest place, by the change of cost it takes in all, for the item at position
    /// `at` of the chain: a free one, or one whose labels in the way find a place in turn
    /// (`depth` levels). Only changes below `limit` count. The change, and the chain from
    /// `at` on: the item's own place, then the other labels that move.
    fn place(
        &mut self,
        s: &mut Solve,
        at: usize,
        mut limit: f64,
        depth: u32,
    ) -> Option<(f64, Chain)> {
        let j = self.chain[at].item;
        let from = s.state.placed[j];
        // a label beside its mark takes a leader for no less important item
        let leaders = from.is_none_or(|c| !s.cands[c as usize].leaders.is_empty())
            || s.pri.prio[j].key >= s.pri.prio[self.root].key;
        self.list(s, j, leaders);
        let old = from.map_or(0.0, |c| item_cost(s, j, c));
        // (the rest of the chain so far: the label removed for the budget, see `attempt`)
        let room = from.is_some() || s.budget_allows(self.chain.len() - 1);
        // the items of the chain, by their number modulo 64
        let mask = self.chain.iter().fold(0, |m, c| m | 1u64 << (c.item % 64));
        let now = self.changes.len();
        // (an item is in a chain once: nothing needs its places meanwhile)
        let mut it = std::mem::replace(&mut self.items[j], Item::NEW);
        if it.seen != now {
            it.seen = now;
            it.ways.fill(0);
        }
        // on the last level a label in the way of a place cannot move aside
        let shut = if depth == 0 && !(at == 0 && self.soft) {
            !mask
        } else {
            0
        };
        let mut best = None;
        for q in 0..it.places.len() {
            let cost = it.costs[q];
            if cost - old >= limit || self.left == 0 {
                break;
            }
            if it.ways[q] & shut != 0 {
                self.left -= 1;
                continue;
            }
            let p = &mut it.places[q];
            if Some(p.cand) == from {
                continue;
            }
            self.left -= 1;
            if !leaders && p.leader || !room {
                continue;
            }
            let own = Move {
                item: j,
                to: To::Place(p.cand),
            };
            // with soft rules also as it is, beside labels it conflicts with at a cost
            if at == 0
                && self.soft
                && s.state
                    .is_free(&s.cands[p.cand as usize], &s.cands, s.obs, j)
            {
                let change = item_cost(s, j, p.cand) - old;
                if change < limit {
                    limit = change;
                    best = Some((change, vec![own]));
                }
            }
            if p.seen as usize != now {
                it.ways[q] = self.look(s, j, p);
            }
            let Some((way, count)) = self.in_the_way(s, p, depth, mask) else {
                continue;
            };
            if self.meets_chain(s, p) {
                continue;
            }
            if count == 0 {
                let change = item_cost(s, j, p.cand) - old;
                if change < limit {
                    limit = change;
                    best = Some((change, vec![own]));
                }
                continue;
            }
            let n = self.chain.len();
            self.chain[at] = own;
            self.chain
                .extend(way[..count].iter().map(|&b| undecided(b)));
            if let Some(change) = self.clear(s, n, count, cost - old, limit, depth - 1) {
                limit = change;
                let mut chain = vec![self.chain[at]];
                chain.extend_from_slice(&self.chain[n..]);
                best = Some((change, chain));
            }
            self.chain.truncate(n);
            self.chain[at] = undecided(j);
        }
        self.items[j] = it;
        best
    }

    /// Find a place for the `count` labels from position `first` of the chain on, which
    /// then holds their moves: the change of cost in all (`sum` so far), below `limit`.
    fn clear(
        &mut self,
        s: &mut Solve,
        first: usize,
        count: usize,
        mut sum: f64,
        limit: f64,
        depth: u32,
    ) -> Option<f64> {
        for at in first..first + count {
            if let Some((change, moves)) = self.place(s, at, limit - sum, depth) {
                sum += change;
                self.chain[at] = moves[0];
                self.chain.extend_from_slice(&moves[1..]);
                continue;
            }
            // removed are labels of less important items: any of a lower tier, and one other
            let b = self.chain[at].item;
            let p = &s.pri.prio;
            sum += REMOVAL + p[b].gain;
            let gone = |m: &Move| m.to == To::Removed && !self.gives_way(s, m.item);
            if !self.remove
                || !self.gives_way(s, b) && self.chain.iter().any(gone)
                || p[b].key <= p[self.root].key
                || s.pri.set_of[b].is_some()
                || sum >= limit
            {
                return None;
            }
            self.chain[at].to = To::Removed;
        }
        Some(sum)
    }

    /// Bring the places of item `j` up to date; from [`COMPLETE_DEPTH`] on all of them, if
    /// it may take a leader (most missing places have one).
    fn list(&mut self, s: &mut Solve, j: usize, leaders: bool) {
        let short = j == self.root && s.is_short(j);
        let it = &self.items[j];
        if self.all && leaders && !(if short { it.laddered } else { it.complete }) {
            // (no missing place is cheaper than a label that costs less than any leader)
            let cheap = |c: u32| {
                s.cands[c as usize].leaders.is_empty() && s.lone_cost(c) <= s.leader_cost_bound(j)
            };
            if j != self.root || !s.state.placed[j].is_some_and(cheap) {
                self.items[j].complete = true;
                self.items[j].laddered |= short;
                s.complete(j, short);
                self.spend(COMPLETE_STEPS);
                self.items[j].listed = usize::MAX;
            }
        }
        if self.items[j].listed == s.by_item[j].len() {
            return;
        }
        let mut places = Vec::with_capacity(s.by_item[j].len());
        let mut area = Rect::EMPTY;
        // a label over the item's mark is in the way of all its places
        let mark = s.state.mark_bbox(j).unwrap_or(Rect::EMPTY);
        for k in 0..s.by_item[j].len() {
            let cand = s.by_item[j][k];
            s.ensure_eval(cand);
            let c = &s.cands[cand as usize];
            if c.feasible {
                let a = c.bbox().union(&mark).inflate(self.reach);
                area = area.union(&a);
                places.push(Place {
                    cost: c.cost + s.state.cover_cost(c),
                    cand,
                    leader: !c.leaders.is_empty(),
                    area: a,
                    seen: NEVER,
                    way: Vec::new(),
                });
            }
        }
        crate::sort::sort_by(&mut places, |a, b| {
            crate::math::cmp_f64(a.cost, b.cost).then(a.cand.cmp(&b.cand))
        });
        let it = &mut self.items[j];
        it.costs = places.iter().map(|p| p.cost).collect();
        it.ways = vec![0; places.len()];
        (it.places, it.area, it.listed) = (places, area, s.by_item[j].len());
    }

    /// Whether place `p` conflicts with a place taken in the chain (the last ones are the
    /// likeliest).
    fn meets_chain(&mut self, s: &Solve, p: &Place) -> bool {
        (0..self.chain.len()).rev().any(|k| match self.chain[k].to {
            To::Place(c) => self.conflict(s, p, c),
            _ => false,
        })
    }

    /// Whether place `p` conflicts with candidate `b` of another item.
    fn conflict(&mut self, s: &Solve, p: &Place, b: u32) -> bool {
        let hash = p.cand.wrapping_mul(0x9e37_79b1);
        let hash = hash.wrapping_add(b.wrapping_mul(0x85eb_ca6b));
        let known = &mut self.pairs[(hash >> (32 - PAIR_BITS)) as usize];
        if known.0 == p.cand && known.1 >> 1 == b {
            return known.1 & 1 == 1;
        }
        let (c, o) = (&s.cands[p.cand as usize], &s.cands[b as usize]);
        let sp = s.state.spacing(c.item as usize, o.item as usize);
        let met = p.area.touches(&o.bbox()) && pair_conflict(c, o, &self.rules, sp)
            || s.state.pair_lower(c, o);
        *known = (p.cand, b << 1 | met as u32);
        met
    }

    /// Bring the labels in the way of place `p` of item `j` up to date; returns their items,
    /// by their number modulo 64.
    fn look(&mut self, s: &mut Solve, j: usize, p: &mut Place) -> u64 {
        if p.seen == NEVER {
            let cand = &s.cands[p.cand as usize];
            s.state
                .conflicts(cand, &s.cands, &self.rules, j, &mut p.way);
        } else {
            // only a label that changed near the place can have come in its way or left it
            for k in p.seen as usize..self.changes.len() {
                let (b, area) = self.changes[k];
                if b == j || !area.touches(&p.area) {
                    continue;
                }
                let met = s.state.placed[b].is_some_and(|c| self.conflict(s, p, c));
                match p.way.binary_search(&(b as u32)) {
                    Ok(at) if !met => _ = p.way.remove(at),
                    Err(at) if met => p.way.insert(at, b as u32),
                    _ => {}
                }
            }
        }
        p.seen = self.changes.len() as u32;
        p.way.iter().fold(0, |m, b| m | 1 << (b % 64))
    }

    /// The labels in the way of place `p`, but those of the chain, and their number; `None`
    /// when they cannot all move aside. `mask`: the chain's items, by their number modulo 64.
    fn in_the_way(
        &self,
        s: &Solve,
        p: &Place,
        depth: u32,
        mask: u64,
    ) -> Option<([usize; WAY], usize)> {
        let (mut way, mut count, mut own) = ([0; WAY], 0, 0);
        for &b in &p.way {
            let b = b as usize;
            if mask >> (b % 64) & 1 == 1 && self.chain.iter().any(|m| m.item == b) {
                continue;
            }
            own += usize::from(!self.gives_way(s, b));
            if depth == 0 || own > BLOCKERS || count == WAY || self.items[b].fixed {
                return None;
            }
            way[count] = b;
            count += 1;
        }
        Some((way, count))
    }

    /// Whether the attempt may remove the label of item `b` whatever else it removes: that of
    /// a lower tier than the item visited.
    fn gives_way(&self, s: &Solve, b: usize) -> bool {
        let tier = |i: usize| (s.pri.prio[i].required, s.pri.prio[i].tier);
        self.remove && tier(b) < tier(self.root)
    }

    /// Make the moves of `chain`, unless they uncover a mark that ends the prefix (see
    /// [`Solve::uncovers`]) or, for a placed item, the costs between the labels moved
    /// leave no gain.
    fn apply(&mut self, s: &mut Solve, chain: &Chain) -> bool {
        let guard = s.prefix_guard();
        let old: Vec<(usize, Option<u32>, Option<Reason>)> = chain
            .iter()
            .map(|m| (m.item, s.state.placed[m.item], s.reasons[m.item]))
            .collect();
        let cost = |s: &mut Solve| -> f64 {
            let mut sum = 0.0;
            for &Move { item: i, .. } in chain {
                if let Some(c) = s.state.placed[i] {
                    sum += item_cost(s, i, c);
                }
            }
            sum
        };
        let before = cost(s);
        for &Move { item: i, .. } in chain {
            s.state.unplace(i, &s.cands);
        }
        for &Move { item: i, to, .. } in chain {
            s.reasons[i] = Some(Reason::OmittedByPriority);
            if let To::Place(c) = to {
                s.state.place(i, c, &s.cands);
                s.reasons[i] = None;
            }
        }
        let left: Vec<u32> = old.iter().filter_map(|o| o.1).collect();
        let undo = guard.is_some_and(|end| s.uncovers(&left, end, &mut Vec::new()))
            || old[0].1.is_some() && cost(s) >= before - 1e-9;
        if undo {
            for &Move { item: i, .. } in chain {
                s.state.unplace(i, &s.cands);
            }
            for (i, c, reason) in old {
                if let Some(c) = c {
                    s.state.place(i, c, &s.cands);
                }
                s.reasons[i] = reason;
            }
            return false;
        }
        for (i, from, _) in old {
            self.note(s, i, from);
        }
        true
    }
}
