//! Solver pipeline (spec §10): candidates → greedy with ladder → local search →
//! verification.

pub mod align;
pub mod column;
pub mod fan;
pub mod greedy;
pub mod local;
pub mod repair;
pub mod state;
pub mod unit;
pub mod verify;

use crate::candidates::{self, Cand, Kind};
use crate::cost::Evaluator;
use crate::env::Env;
use crate::generate::{self, Supports};
use crate::geom::Rect;
use crate::grid::occupancy::Occupancy;
use crate::index::StaticIndex;
use crate::labels::{self, Measurer, Variant};
use crate::math::maxf;
use crate::model::opts::{Models, Omission, Step};
use crate::model::{Model, WarmLeader};
use crate::obstacles::Obstacles;
use crate::priority::Priorities;
use state::{pair_conflict, LowerMarks, State};

/// Why an item ended up unplaced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    OmittedByPriority,
    /// During the solve: no free candidate found ([`Solve::omission`] tells why).
    NoFeasibleCandidate,
    BudgetExhausted,
    KeepWith,
    Grouped,
    /// Beyond the working extent of a window (spec §2.3).
    Outside,
}

impl Reason {
    pub fn name(self) -> &'static str {
        match self {
            Reason::OmittedByPriority => "omitted_by_priority",
            Reason::NoFeasibleCandidate => "no_feasible_candidate",
            Reason::BudgetExhausted => "budget_exhausted",
            Reason::KeepWith => "keep_with",
            Reason::Grouped => "grouped",
            Reason::Outside => "outside",
        }
    }
}

/// Statically feasible candidates an explanation looks at (the cheapest of the kept
/// ones, or the first ones found by `Solve::feasible_unfiltered`).
pub const EXPLAIN_CANDIDATES: usize = 5;

/// The level-0 candidates of this many items are generated in parallel (feature
/// `parallel`).
const PARALLEL_ITEMS: usize = 64;

/// Which distant candidates a generation makes (spec §6.4).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reach {
    /// The first search: the directions of the leader style on the rings up to
    /// `max_distance`, and the free-space seeds.
    First,
    /// The refined search: the directions between those tried.
    Refine,
    /// The ladder's `distant:f` step: the rings beyond `max_distance`, up to `f` times it.
    Far(f64),
}

/// The free-space seeds (`seeds`, an item's), directions and ring band (`distant:f`) of
/// the distant candidates of search `reach`: the fallback search has no seeds.
#[allow(clippy::type_complexity)]
fn rays<'s>(
    seeds: &'s Option<Vec<crate::leaders::NearSeed>>,
    first: &'s [(f64, crate::geom::P)],
    refined: &'s [(f64, crate::geom::P)],
    far: &'s [(f64, crate::geom::P)],
    reach: Reach,
) -> (
    &'s [crate::leaders::NearSeed],
    &'s [(f64, crate::geom::P)],
    Option<f64>,
) {
    match reach {
        Reach::First => (seeds.as_deref().unwrap_or(&[]), first, None),
        Reach::Refine => (&[], refined, None),
        Reach::Far(f) => (&[], far, Some(f)),
    }
}

/// Everything the solver works on.
pub struct Solve<'a> {
    pub model: &'a Model,
    pub obs: &'a Obstacles,
    pub env: &'a dyn Env,
    pub pri: &'a Priorities,
    pub measurer: Measurer<'a>,
    pub variants: Vec<Vec<Variant>>,
    pub cands: Vec<Cand>,
    /// Candidate ids per item (all generated levels).
    pub by_item: Vec<Vec<u32>>,
    /// Index of level-0 candidate bounding boxes (for live counts and lookahead).
    pub cand_ix: StaticIndex,
    pub n_level0: usize,
    /// Models in effect per item (grows with the `distant`/`boundary` steps).
    pub models: Vec<Models>,
    pub state: State,
    pub reasons: Vec<Option<Reason>>,
    /// Ladder steps an item went through (placed or not).
    pub steps_tried: Vec<Vec<String>>,
    /// Highest ladder level generated per item.
    pub level_done: Vec<u8>,
    /// Level-0 distant candidates not generated yet (they are created on demand).
    pub distant_pending: Vec<bool>,
    /// Items that list all their feasible level-0 places beside (or in) their marks.
    beside_kept: Vec<bool>,
    /// Whether the pruning dropped a place of an item (spec §6.7).
    pruned: Vec<bool>,
    /// Whether an item has got all the places it can have without a label (see
    /// [`Solve::complete`]).
    pub exhausted: Vec<bool>,
    /// The labels after the greedy pass, whose places its candidates were filtered by
    /// (spec §6.7).
    pub first: Vec<Option<u32>>,
    /// Candidates of each item dropped during generation because their box covers an item
    /// mark (reported as `items` among the blocking classes).
    pub static_dropped: Vec<u32>,
    /// Items that lack candidates which placed labels blocked while they were generated.
    pub label_dropped: Vec<bool>,
    /// The warm-start candidate of each item (see `warm_candidate`).
    pub warm_cand: Vec<Option<u32>>,
    /// Whether each item can take the fan slot level with its anchor on the left and on the
    /// right, for the variant it was last asked with (see `fan::column`).
    pub fan_level: Vec<[Option<(usize, bool)>; 2]>,
    /// Items whose label is pinned to its warm-start box (`warm_start.pin`, spec §10.1):
    /// nothing moves or removes it.
    pub pinned: Vec<bool>,
    /// The warm-start candidate of each item for a ladder variant, once computed (see
    /// [`Solve::warm_ladder_candidate`]).
    pub warm_ladder: Vec<Option<Option<u32>>>,
    /// The warm-start box of each item with its level-0 variant, feasible or not (for
    /// nudges, see [`Solve::warm_nudges`]).
    pub warm_box: Vec<Option<(usize, Rect)>>,
    /// The nudged warm-start candidates of each item with their step index, once made.
    pub warm_nudge: Vec<Option<Vec<(usize, u32)>>>,
    /// Directions of distant candidates (see `leaders::distant_dirs`).
    pub distant_dirs: Vec<(f64, crate::geom::P)>,
    /// Directions of the refined search for distant candidates (see
    /// `leaders::refined_dirs`): empty where there is none.
    pub refined_dirs: Vec<(f64, crate::geom::P)>,
    /// The items the refined search ran for (see [`Solve::refine_distant`]).
    pub refined: Vec<bool>,
    /// Directions of the ladder's `distant:f` step: those of the first search, then those
    /// of the refined search.
    pub far_dirs: Vec<(f64, crate::geom::P)>,
    /// Support points of each item's mark for adjacent and slider candidates, once needed.
    pub supports: Vec<Supports>,
    /// Free-space seeds near each item (`leaders::item_seeds`), once needed.
    pub seeds: Vec<Option<Vec<crate::leaders::NearSeed>>>,
    /// A search for the places of a `keep_with` set stopped at its limit (spec §10.3).
    pub gave_up: bool,
    pub iterations: u64,
    pub time_guard_hit: bool,
    /// The host cancelled the solve (sticky once seen; see [`Solve::poll_cancel`]).
    pub cancelled: bool,
}

impl<'a> Solve<'a> {
    pub fn new(
        model: &'a Model,
        obs: &'a Obstacles,
        env: &'a dyn Env,
        pri: &'a Priorities,
        measurer: Measurer<'a>,
        variants: Vec<Vec<Variant>>,
    ) -> Solve<'a> {
        let n = model.items.len();
        let distant_dirs = crate::leaders::distant_dirs(model);
        let refined_dirs = crate::leaders::refined_dirs(model);
        Solve {
            model,
            obs,
            env,
            pri,
            measurer,
            variants,
            cands: Vec::new(),
            by_item: vec![Vec::new(); n],
            cand_ix: StaticIndex::new(vec![], &model.extent, obs.index_cell),
            n_level0: 0,
            models: model.items.iter().map(|it| it.models).collect(),
            state: State::new(
                n,
                &model.extent,
                obs.index_cell,
                pri.prio.iter().map(|p| p.key).collect(),
                model.items.iter().map(|it| it.len.clearance).collect(),
                model.items.iter().map(|it| it.em()).collect(),
                (0..n).map(|i| crate::leaders::roots(model, i)).collect(),
                model.items.iter().map(|it| it.len.label_gap()).collect(),
                la_expr::det_math::cos_deg(crate::leaders::MIN_ANGLE),
                obs.dynamic.lower_cover.then(|| {
                    let last = obs.dynamic.label_lower != crate::obstacles::AvoidW::Ignore;
                    LowerMarks::new(
                        model.items.iter().map(|it| it.mark().cloned()).collect(),
                        (0..n).map(|k| model.group_rep(k)).collect(),
                        model
                            .items
                            .iter()
                            .map(|it| last && !it.extended())
                            .collect(),
                        &model.extent,
                        obs.index_cell,
                    )
                }),
            )
            .with_stubs(model.placement.stubs),
            reasons: vec![None; n],
            steps_tried: vec![Vec::new(); n],
            level_done: vec![0; n],
            distant_pending: vec![false; n],
            beside_kept: vec![false; n],
            pruned: vec![false; n],
            exhausted: vec![false; n],
            first: vec![None; n],
            warm_cand: vec![None; n],
            fan_level: vec![[None; 2]; n],
            pinned: vec![false; n],
            warm_ladder: vec![None; n],
            warm_box: vec![None; n],
            warm_nudge: vec![None; n],
            static_dropped: vec![0; n],
            label_dropped: vec![false; n],
            far_dirs: [&distant_dirs[..], &refined_dirs[..]].concat(),
            distant_dirs,
            refined_dirs,
            refined: vec![false; n],
            supports: (0..n).map(|_| Supports::new()).collect(),
            seeds: vec![None; n],
            gave_up: false,
            iterations: 0,
            time_guard_hit: false,
            cancelled: false,
        }
    }

    /// The variant of item `j` in a column (fan or boundary, spec §6.6, §6.8): its placed
    /// one, with `full` at full size when the ladder shrank it; without a label its first.
    pub fn column_variant(&self, j: usize, full: bool) -> usize {
        self.state.placed[j].map_or(0, |c| {
            let v = self.cands[c as usize].variant as usize;
            if full {
                labels::full_size(&self.variants[j], v)
            } else {
                v
            }
        })
    }

    /// Whether the ladder shrank the label of one of `members`: a column takes them at full
    /// size first, and at their placed sizes only when that fails (spec §6.6, §6.8).
    pub fn any_shrunk(&self, members: &[usize]) -> bool {
        members
            .iter()
            .any(|&j| self.column_variant(j, true) != self.column_variant(j, false))
    }

    /// Generate and evaluate candidates for the variants `vis` of item `i` with `models`.
    pub fn generate(&mut self, i: usize, vis: &[usize], models: Models, level: u8) -> Vec<u32> {
        if self.model.is_group_member(i) || self.model.is_beyond(i) {
            return vec![];
        }
        self.generate_mode(i, vis, models, level, false, Reach::First)
    }

    /// Collect the free-space seeds near item `i` (once), when `models` has distant
    /// candidates that use them (spec §4.7).
    fn ensure_seeds(&mut self, i: usize, models: Models) {
        if models.has(Models::DISTANT)
            && self.obs.free_space_seeds(self.model)
            && self.seeds[i].is_none()
        {
            let fs = self.obs.free_space(self.model);
            self.seeds[i] = Some(crate::leaders::item_seeds(fs, &self.model.items[i]));
        }
    }

    /// The first `k` statically feasible candidates of item `i`, generated again without the
    /// pruning and the placed-label filter of [`Solve::generate_mode`], in generation order:
    /// those of its variants, then those of the fallback search that ran for it; with `free`,
    /// after them also those that pass the filter; and whether the filter dropped any. For
    /// [`Solve::add_places`] and [`Solve::omission`].
    fn feasible_unfiltered(&mut self, i: usize, k: usize, free: bool) -> (Vec<Cand>, bool) {
        let (model, obs) = (self.model, self.obs);
        let item = &model.items[i];
        let models = self.models[i];
        self.ensure_seeds(i, models);
        let mut ev = Evaluator::new(model, obs, self.env);
        let prio = &self.pri.prio;
        let key = prio[i].key;
        let ahead = |j: usize| prio[j].key <= key;
        // most places in a crowd cover a mark or, once `k` are found, a placed label: these
        // are skipped before their leaders are built (the marks unless a grid holds them)
        let dy = &obs.dynamic;
        let hard = dy.label_items.is_hard() || dy.label_lower.is_hard();
        let marks = hard && obs.item_occ.is_none();
        let blocked = std::cell::Cell::new(false);
        let mut out = Vec::new();
        let mut at = 0;
        // then the fallback search that ran for the item: the refined search, then the
        // ladder's `distant:f` steps (spec §6.4)
        let mut reaches = vec![Reach::First];
        if self.refined[i] {
            reaches.push(Reach::Refine);
        }
        for (si, step) in self.model.ladder.iter().enumerate() {
            if let Step::Far(f) = *step {
                if self.level_done[i] as usize > si {
                    reaches.push(Reach::Far(f));
                }
            }
        }
        for reach in reaches {
            for vi in 0..self.variants[i].len() {
                let v = &self.variants[i][vi];
                let m = match reach {
                    Reach::First => models,
                    // the fallback search: the item's full labels alone
                    Reach::Refine | Reach::Far(_) if v.level > 0 => continue,
                    _ => Models(Models::DISTANT),
                };
                if m.0 == 0 {
                    continue;
                }
                let level0 = reach == Reach::First && v.level == 0;
                // whether distant ones were made before
                let made = !(level0 && self.distant_pending[i]);
                // those beside the mark are listed, unless some were pruned
                let listed = level0 && self.beside_kept[i];
                let ids: &[u32] = if listed { &self.by_item[i] } else { &[] };
                let known: Vec<Cand> = (ids.iter())
                    .take_while(|&&c| (c as usize) < self.n_level0)
                    .map(|&c| &self.cands[c as usize])
                    .filter(|c| c.variant as usize == vi && c.feasible && !c.warm)
                    .filter(|c| matches!(c.kind, Kind::Adjacent | Kind::Slider | Kind::Internal))
                    .cloned()
                    .collect();
                let (seeds, dirs, far) = rays(
                    &self.seeds[i],
                    &self.distant_dirs,
                    &self.refined_dirs,
                    &self.far_dirs,
                    reach,
                );
                let labels = out.len() >= k && dy.label_labels.is_hard();
                let (state, cands) = (&self.state, &self.cands);
                let skip = |r: &Rect| {
                    if marks && obs.covers_mark(model, i, r) {
                        return true;
                    }
                    let in_way = labels && state.label_in_way(r, i, key, cands);
                    blocked.set(blocked.get() || in_way);
                    in_way
                };
                let (fresh, ..) = raw_candidates(
                    model,
                    obs,
                    item,
                    &self.supports[i],
                    &self.variants[i],
                    &[vi],
                    !listed,
                    m,
                    v.level,
                    seeds,
                    dirs,
                    far,
                    if marks || labels {
                        Skip::If(&skip)
                    } else {
                        Skip::None
                    },
                );
                for mut c in known.into_iter().chain(fresh) {
                    if out.len() >= k {
                        let hit = self.state.first_conflict(&c, &self.cands, obs, i, ahead);
                        if hit.is_some() {
                            blocked.set(true);
                            continue;
                        }
                    }
                    if !c.evaluated {
                        let twin = if made || c.kind != Kind::Distant {
                            self.twin(i, &c, &mut at)
                        } else {
                            None
                        };
                        match twin {
                            Some(t) => {
                                (c.cost, c.feasible, c.evaluated) = (t.cost, t.feasible, true)
                            }
                            None => ev.eval_usable(&mut c, v),
                        }
                    }
                    if c.feasible {
                        out.push(c);
                        if out.len() == k && !free {
                            return (out, false);
                        }
                    }
                }
            }
        }
        (out, blocked.get())
    }

    /// The evaluated candidate of item `i` that is the same as the raw candidate `c`: most
    /// were evaluated when they were generated the first time, in about the same order, so
    /// the search starts at position `at` of the item's list, behind the last one found.
    fn twin(&self, i: usize, c: &Cand, at: &mut usize) -> Option<&Cand> {
        let ids = &self.by_item[i];
        for k in (*at..ids.len()).chain(0..*at) {
            let t = &self.cands[ids[k] as usize];
            if t.rect == c.rect && t.evaluated && !t.warm && t.same_place(c) {
                *at = k + 1;
                return Some(t);
            }
        }
        None
    }

    /// Give item `i` all its places (spec §10.2): every statically feasible candidate,
    /// those that the pruning and the placed-label filter of §6.7 dropped included; with
    /// `ladder`, those of the whole ladder.
    pub fn complete(&mut self, i: usize, ladder: bool) {
        self.add_places(i, usize::MAX, false, ladder);
    }

    /// Give item `i` of a pinned solve, which has no label, the places it may take there
    /// (spec §10.1): as [`Solve::complete`], but only the ones that no label or leader of
    /// higher or equal priority blocks, as none of those moves any more. The first
    /// [`EXPLAIN_CANDIDATES`] whether blocked or not, when they are to explain its omission.
    pub fn complete_free(&mut self, i: usize) {
        let explain = self.model.output.explanations;
        self.add_places(i, if explain { EXPLAIN_CANDIDATES } else { 0 }, true, true);
    }

    /// Exchange the candidates of item `i` for [`Solve::feasible_unfiltered`].
    fn add_places(&mut self, i: usize, k: usize, free: bool, ladder: bool) {
        if self.model.is_group_member(i) || self.model.is_beyond(i) {
            return;
        }
        let placed = self.state.placed[i];
        if ladder {
            for si in 0..self.model.ladder.len() {
                if self.level_done[i] as usize <= si {
                    self.ladder_candidates(i, si);
                }
                if self.model.ladder[si] == Step::Distant {
                    self.refine_distant(i, (si + 1) as u8);
                }
            }
        }
        self.exhausted[i] |= ladder;
        if self.model.output.explanations {
            // (the rejected ones stay for the explanation of an omitted item, spec §9.3)
            for k in 0..self.by_item[i].len() {
                self.ensure_eval(self.by_item[i][k]);
            }
        }
        let all;
        (all, self.label_dropped[i]) = self.feasible_unfiltered(i, k, free);
        self.distant_pending[i] = false;
        self.beside_kept[i] = false;
        let cands = &self.cands;
        self.by_item[i].retain(|&c| {
            let k = &cands[c as usize];
            Some(c) == placed || k.warm || (k.evaluated && !k.feasible)
        });
        for c in all {
            self.by_item[i].push(self.cands.len() as u32);
            self.cands.push(c);
        }
    }

    /// The boxes, with their leaders, that labels have left since the greedy pass.
    pub fn left(&self) -> Vec<Rect> {
        let moved = self.first.iter().zip(&self.state.placed);
        moved
            .filter(|(from, now)| from != now)
            .filter_map(|(from, _)| from.map(|c| self.cands[c as usize].bbox()))
            .collect()
    }

    /// Whether a free place of the omitted item `i` can be missing among its candidates
    /// (spec §10.3); `left`: [`Solve::left`].
    pub fn lacks_places(&self, i: usize, left: &[Rect]) -> bool {
        if self.exhausted[i] {
            return false;
        }
        // (an item can lose its label before it has come to all steps)
        let steps = self.model.ladder.iter().filter(|s| **s != Step::Omit);
        if self.pruned[i] || self.distant_pending[i] || steps.count() > self.level_done[i].into() {
            return true;
        }
        let reach = self.reach(i);
        left.iter().any(|r| reach.is_none_or(|b| b.touches(r)))
    }

    /// A box around every label with its leader that item `i` can have, and the gaps they
    /// keep; none for an item whose labels can be anywhere.
    fn reach(&self, i: usize) -> Option<Rect> {
        let item = &self.model.items[i];
        let models = self.models[i];
        if models.has(Models::BOUNDARY)
            || item.area.is_some()
            || item.line.is_some()
            || !self.model.group_members(i).is_empty()
        {
            return None;
        }
        let len = &item.len;
        let mut far = len.offset + len.stub_length;
        if models.has(Models::DISTANT) {
            far = maxf(far, len.anchor_gap + len.leader_max);
        }
        let size = |f: fn(&Variant) -> f64| self.variants[i].iter().map(f).fold(0.0, maxf);
        let gap = self.state.leader_reach(&self.obs.dynamic) + self.state.margin_max() + 1.0;
        let (dx, dy) = (far + size(|v| v.w) + gap, far + size(|v| v.h) + gap);
        let b = item.shape.bbox();
        Some(Rect::new(b.x0 - dx, b.y0 - dy, b.x1 + dx, b.y1 + dy))
    }

    /// Why item `i` has no label and, with the explanations of `output.include`, its best feasible
    /// candidates, which placed labels block (spec §9.3): the [`EXPLAIN_CANDIDATES`]
    /// cheapest kept ones, else the first ones of those dropped while they were generated.
    /// Without the option, a candidate blocked before it was evaluated counts as feasible.
    pub fn omission(&mut self, i: usize) -> (Reason, Vec<Cand>) {
        let reason = self.reasons[i].unwrap_or(Reason::OmittedByPriority);
        let open = reason == Reason::NoFeasibleCandidate;
        let mut best = Vec::new();
        let blocked = if self.model.output.explanations {
            let mut kept = Vec::new();
            for k in 0..self.by_item[i].len() {
                let id = self.by_item[i][k];
                self.ensure_eval(id);
                let c = &self.cands[id as usize];
                if c.feasible {
                    kept.push((c.cost, id));
                }
            }
            crate::sort::sort_by(&mut kept, |a, b| {
                crate::math::cmp_f64(a.0, b.0).then(a.1.cmp(&b.1))
            });
            kept.truncate(EXPLAIN_CANDIDATES);
            best.extend(kept.iter().map(|&(_, id)| self.cands[id as usize].clone()));
            if open && best.is_empty() && !self.exhausted[i] {
                best = self.feasible_unfiltered(i, EXPLAIN_CANDIDATES, false).0;
                crate::sort::sort_by(&mut best, |a, b| crate::math::cmp_f64(a.cost, b.cost));
            }
            !best.is_empty()
        } else {
            self.label_dropped[i]
                || self.by_item[i].iter().any(|&c| {
                    let c = &self.cands[c as usize];
                    c.feasible || !c.evaluated
                })
        };
        if open && blocked {
            (Reason::OmittedByPriority, best)
        } else {
            (reason, best)
        }
    }

    /// Statically evaluate candidate `cid` if it is not evaluated yet.
    pub fn ensure_eval(&mut self, cid: u32) {
        if self.cands[cid as usize].evaluated {
            return;
        }
        let c = &mut self.cands[cid as usize];
        let v = &self.variants[c.item as usize][c.variant as usize];
        let mut ev = Evaluator::new(self.model, self.obs, self.env);
        // nothing compares the cost of an infeasible candidate evaluated here: the
        // evaluation stops at its first violation, unless the candidates are listed
        if self.model.output.candidates {
            ev.eval(c, v, None);
        } else {
            ev.eval_usable(c, v);
        }
    }

    /// `lazy`: skip static evaluation and pruning (ladder candidates; see `ensure_eval`).
    /// `reach`: the distant candidates; those of the fallback search (the refined
    /// search, see [`Solve::refine_distant`], or the ladder's `distant:f` step) have no
    /// free-space seeds.
    pub fn generate_mode(
        &mut self,
        i: usize,
        vis: &[usize],
        models: Models,
        level: u8,
        lazy: bool,
        reach: Reach,
    ) -> Vec<u32> {
        // (the label over its mark is in the way of all places of an item)
        if self.state.mark_covered(i, &self.cands) {
            self.label_dropped[i] = true;
            return Vec::new();
        }
        let item = &self.model.items[i];
        if reach == Reach::First {
            self.ensure_seeds(i, models);
        }
        let (seeds, dirs, far) = rays(
            &self.seeds[i],
            &self.distant_dirs,
            &self.refined_dirs,
            &self.far_dirs,
            reach,
        );
        // While labels are placed (ladder steps, on-demand distant candidates), candidates
        // blocked (hard) by a placed label or leader of higher or equal priority are
        // dropped (spec §6.7): they cannot be used while that label stays. The local search,
        // which can move it, generates them again (`complete`). The occupancy grid, or while
        // it holds less important labels too (pinned ones) a test of the box, rejects most of
        // them before their leaders are built; the exact test below decides the rest.
        let key_i = self.pri.prio[i].key;
        let filter = self.state.n_placed > 0;
        let in_way;
        let skip = if !filter || !self.obs.dynamic.label_labels.is_hard() {
            Skip::None
        } else if self.state.max_placed_key().is_some_and(|k| k <= key_i) {
            Skip::Placed(self.state.occupancy())
        } else {
            let (state, cands) = (&self.state, &self.cands);
            in_way = move |r: &Rect| state.label_in_way(r, i, key_i, cands);
            Skip::If(&in_way)
        };
        let (mut fresh, dropped, skipped) = raw_candidates(
            self.model,
            self.obs,
            item,
            &self.supports[i],
            &self.variants[i],
            vis,
            true,
            models,
            level,
            seeds,
            dirs,
            far,
            skip,
        );
        self.static_dropped[i] += dropped;
        let n_fresh = fresh.len();
        if reach != Reach::First {
            for c in &mut fresh {
                c.fallback = true;
            }
        }
        if filter {
            let prio = &self.pri.prio;
            let (state, cands, obs) = (&mut self.state, &self.cands, self.obs);
            fresh.retain(|c| {
                state
                    .first_conflict(c, cands, obs, i, |j| prio[j].key <= key_i)
                    .is_none()
            });
        }
        self.label_dropped[i] |= skipped || fresh.len() < n_fresh;
        if !lazy {
            let made = fresh.len();
            fresh = evaluate_and_prune(self.model, self.obs, self.env, &self.variants[i], fresh);
            self.pruned[i] |= fresh.len() < made;
        }
        let mut ids = Vec::with_capacity(fresh.len());
        for c in fresh {
            ids.push(self.cands.len() as u32);
            self.cands.push(c);
        }
        self.by_item[i].extend_from_slice(&ids);
        ids
    }

    /// Level-0 candidates of all items, then the candidate index. Distant candidates are
    /// generated on demand (see [`Solve::ensure_distant`]).
    pub fn generate_level0(&mut self) {
        let n = self.model.items.len();
        // no label is placed yet, so the candidates of every item depend on the item
        // alone: generated per item and numbered in item order
        let (model, obs) = (self.model, self.obs);
        let variants = &self.variants;
        let mut warm: Vec<Option<Cand>> = vec![None; n];
        if !model.warm.is_empty() {
            for (i, item) in model.items.iter().enumerate() {
                self.warm_box[i] = warm_variant(model, item, &variants[i]);
            }
            let boxes = &self.warm_box;
            warm = self.each_item(|env, i| {
                warm_candidate(model, obs, env, &model.items[i], &variants[i], boxes[i]?)
            });
            warm.resize(n, None); // (some are missing after a cancellation)
        }
        let sure = self.sure_pins(&warm);
        let (dirs, supports) = (&self.distant_dirs, &self.supports);
        let models: Vec<Models> = self
            .models
            .iter()
            .map(|m| Models(m.0 & !Models::DISTANT))
            .collect();
        let generated: Vec<(Vec<Cand>, u32, bool)> = self.each_item(|env, i| {
            if model.is_group_member(i) || model.is_beyond(i) || sure[i] {
                return (Vec::new(), 0, false);
            }
            let vis: Vec<usize> = (0..variants[i].len()).collect();
            let (fresh, dropped, _) = raw_candidates(
                model,
                obs,
                &model.items[i],
                &supports[i],
                &variants[i],
                &vis,
                true,
                models[i],
                0,
                &[],
                dirs,
                None,
                Skip::None,
            );
            let made = fresh.len();
            let kept = evaluate_and_prune(model, obs, env, &variants[i], fresh);
            let pruned = kept.len() < made;
            (kept, dropped, pruned)
        });
        self.cancelled |= generated.len() < n;
        // room for the candidates of all items at once: what the list would have after
        // growing for each of them, a power of two, so that it is no larger when the
        // leaders, the ladder and the search add theirs
        let total: usize = generated.iter().map(|g| g.0.len()).sum();
        let room = (self.cands.len() + total).next_power_of_two();
        self.cands.reserve_exact(room - self.cands.len());
        for (i, ((kept, dropped, pruned), warm)) in generated.into_iter().zip(warm).enumerate() {
            let warm = warm.filter(|c| !out_of_sight(&model.items[i], c, kept.iter()));
            self.pruned[i] = pruned;
            self.beside_kept[i] = !pruned && !sure[i];
            self.distant_pending[i] = self.models[i].has(Models::DISTANT);
            self.static_dropped[i] += dropped;
            self.by_item[i].reserve_exact(kept.len() + usize::from(warm.is_some()));
            for c in kept {
                self.by_item[i].push(self.cands.len() as u32);
                self.cands.push(c);
            }
            if let Some(c) = warm {
                self.warm_cand[i] = Some(self.cands.len() as u32);
                self.by_item[i].push(self.cands.len() as u32);
                self.cands.push(c);
            }
        }
        // auto preset: enable distant labels when crowded
        if let Some((frac, crowded_models)) = self.model.auto_crowded {
            // (the items a window labels: those beyond its working extent have no candidates)
            let n_labeled = n - self.model.beyond.iter().filter(|&&b| b).count();
            let lacking = (0..n)
                .filter(|&i| {
                    !self.model.is_beyond(i)
                        && !self.by_item[i].iter().any(|&c| {
                            let c = &self.cands[c as usize];
                            c.feasible
                                && matches!(c.kind, Kind::Adjacent | Kind::Slider | Kind::Internal)
                        })
                })
                .count();
            if n > 0 && lacking as f64 > frac * n_labeled as f64 {
                for (i, &sure) in sure.iter().enumerate() {
                    if self.poll_cancel() {
                        break;
                    }
                    let add = Models(crowded_models.0 & !self.models[i].0);
                    if add.0 != 0 {
                        self.models[i] = Models(self.models[i].0 | add.0);
                        if add.has(Models::DISTANT) {
                            self.distant_pending[i] = true;
                        }
                        let rest = Models(add.0 & !Models::DISTANT);
                        if rest.0 != 0 && !sure {
                            let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                            self.generate(i, &vis, rest, 0);
                            self.beside_kept[i] = false; // (not in the order of `feasible_unfiltered`)
                        }
                    }
                }
            }
        }
        self.n_level0 = self.cands.len();
        // (the greedy pass, which alone asks this index, passes over an infeasible candidate)
        let place = |c: &Cand| if c.feasible { c.bbox() } else { Rect::EMPTY };
        self.cand_ix = StaticIndex::new(
            self.cands.iter().map(place).collect(),
            &self.model.extent,
            self.obs.index_cell,
        );
    }

    /// `f(env, i)` for every item: in parallel with the `parallel` feature, unless the host
    /// evaluates costs itself (without its callbacks no evaluation uses the environment). The
    /// host is asked for a cancellation between parts of the items: the others are left out.
    fn each_item<T: Send>(&self, f: impl Fn(&dyn Env, usize) -> T + Sync + Send) -> Vec<T> {
        let n = self.model.items.len();
        let mut out = Vec::with_capacity(n);
        while out.len() < n && !self.env.cancelled() {
            let from = out.len();
            if self.env.has_cost_callback() {
                out.push(f(self.env, from));
                continue;
            }
            let part = (16 * crate::par::threads()).min(n - from);
            let least = if n < PARALLEL_ITEMS { usize::MAX } else { 2 };
            let of = |k| f(&crate::env::BasicEnv, from + k);
            out.extend(crate::par::map(part, least, of));
        }
        out
    }

    /// The items sure to be pinned to their warm-start candidates (`warm`, spec §10.1): they
    /// need no other ones. With `pin: true` and no label budget, those whose candidate is
    /// clear of every place another label may be pinned to.
    fn sure_pins(&self, warm: &[Option<Cand>]) -> Vec<bool> {
        let (m, n) = (self.model, warm.len());
        let mut sure = vec![false; n];
        if !m.warm_pin || m.warm_yield || m.max_labels.is_some() {
            return sure;
        }
        let places: Vec<Rect> = (0..n).map(|i| self.pin_place(i, &warm[i])).collect();
        let dy = &self.obs.dynamic;
        let reach = 1e-6 + self.state.leader_reach(dy) + self.state.margin_max();
        let ix = StaticIndex::new(
            places.iter().map(|r| r.inflate(reach)).collect(),
            &m.extent,
            self.obs.index_cell,
        );
        for (i, c) in warm.iter().enumerate() {
            let Some(c) = c.as_ref().filter(|_| !places[i].is_empty()) else {
                continue;
            };
            // (a `keep_with` set may lose its pins; the `auto` preset counts the items without
            // a place beside their marks; a box out of view may give way to another place)
            let out_of_view = m.items[i].view.is_some_and(|v| !v.touches(&c.rect));
            if self.pri.set_of[i].is_some()
                || m.auto_crowded.is_some() && c.kind == Kind::Distant
                || out_of_view
            {
                continue;
            }
            let clash = |j: u32| {
                let j = j as usize;
                j != i
                    && warm[j].as_ref().is_none_or(|o| {
                        pair_conflict(c, o, dy, self.state.spacing(i, j))
                            || self.state.pair_lower(c, o)
                    })
            };
            sure[i] = ix.find(&places[i], clash).is_none();
        }
        sure
    }

    /// The bounding box of the label that item `i` may be pinned to, its leader and the
    /// item's mark: of the warm-start candidate `c`, or without one of the warm-start box of
    /// a ladder variant (see [`Solve::warm_ladder_candidate`]). Empty without either.
    fn pin_place(&self, i: usize, c: &Option<Cand>) -> Rect {
        let (m, item) = (self.model, &self.model.items[i]);
        if !m.pins(i) || m.is_group_member(i) || m.is_beyond(i) {
            return Rect::EMPTY;
        }
        let mark = item.shape.bbox();
        if let Some(c) = c {
            return mark.union(&c.bbox());
        }
        let Some(Some(b)) = m.warm.get(&item.id) else {
            return Rect::EMPTY;
        };
        if self.warm_box[i].is_some() {
            return Rect::EMPTY; // a full label, not feasible there
        }
        // however it is turned, with leaders that start at the gap from the marks
        let r = 0.5 * crate::math::len2d(b.w(), b.h()) + 0.5;
        let gap = item.len.anchor_gap;
        let mut place = Rect::from_center(b.center(), r, r).union(&mark.inflate(gap));
        for &k in m.group_members(i) {
            let mark = m.leader_mark(i, Some(k as u32)).1.bbox();
            place = place.union(&mark.inflate(gap));
        }
        if let Some(WarmLeader::Line { pts, curve, .. }) = m.warm_leaders.get(&item.id) {
            let points = pts.iter().chain(curve.iter().flatten());
            place = points.fold(place, |r, &p| r.add_point(p));
        }
        place
    }

    /// Generate the pending level-0 distant candidates of item `i` (once).
    pub fn ensure_distant(&mut self, i: usize) -> Vec<u32> {
        if !self.distant_pending[i] {
            return vec![];
        }
        self.distant_pending[i] = false;
        let vis: Vec<usize> = (0..self.variants[i].len())
            .filter(|&v| self.variants[i][v].level == 0)
            .collect();
        self.generate(i, &vis, Models(Models::DISTANT), 0)
    }

    /// The refined search for item `i` (spec §6.4): distant candidates of ladder level
    /// `level` for its full labels, in the directions between those tried, generated like a
    /// ladder step's. None without a refined search, or once it has run for the item.
    pub fn refine_distant(&mut self, i: usize, level: u8) -> Vec<u32> {
        if self.refined_dirs.is_empty() || self.refined[i] {
            return Vec::new();
        }
        self.refined[i] = true;
        let vis = self.full_labels(i);
        self.generate_mode(i, &vis, Models(Models::DISTANT), level, true, Reach::Refine)
    }

    /// The full labels of item `i` (its level-0 variants), which the fallback search
    /// tries (spec §6.4).
    fn full_labels(&self, i: usize) -> Vec<usize> {
        (0..self.variants[i].len())
            .filter(|&v| self.variants[i][v].level == 0)
            .collect()
    }

    /// What candidate `c` of item `i` costs the solver besides its static cost: the soft
    /// costs against the placed labels and leaders (`State::dynamic_cost`), and the marks of
    /// less important items it covers ([`State::cover_cost`]).
    #[inline]
    pub fn dynamic_cost(&mut self, i: usize, c: u32) -> f64 {
        let cand = &self.cands[c as usize];
        self.state.dynamic_cost(cand, &self.cands, self.obs, i) + self.state.cover_cost(cand)
    }

    /// What candidate `c` costs the solver whatever labels are around it.
    pub fn lone_cost(&self, c: u32) -> f64 {
        let c = &self.cands[c as usize];
        c.cost + self.state.cover_cost(c)
    }

    /// Whether candidate `c` is a last resort: its label covers the mark of a less
    /// important item (spec §10.1).
    pub fn is_last(&self, c: u32) -> bool {
        self.state.cover_cost(&self.cands[c as usize]) > 0.0
    }

    /// Whether item `i` still lacks a good place: it has no label, or its label is a last
    /// resort (with `prefix` omission that is good: the marks it covers do not end the
    /// prefix).
    pub fn is_short(&self, i: usize) -> bool {
        let prefix = self.model.omission == Omission::Prefix;
        self.state.placed[i].is_none_or(|c| !prefix && self.is_last(c))
    }

    /// Whether `priority.budget.max_labels` labels are placed.
    #[inline]
    pub fn label_cap_reached(&self) -> bool {
        self.model
            .max_labels
            .is_some_and(|m| self.state.n_placed >= m)
    }

    /// Whether `priority.budget.max_labels` allows one more label once `removed` placed ones
    /// are removed.
    pub fn budget_allows(&self, removed: usize) -> bool {
        self.model
            .max_labels
            .is_none_or(|m| self.state.n_placed < m + removed)
    }

    /// With a budget (`priority.budget`), the placed items, the least important first (for
    /// [`Solve::budget_below`]).
    pub fn budget_holders(&self) -> Vec<u32> {
        if self.model.max_labels.is_none() {
            return Vec::new();
        }
        let placed = |&&j: &&usize| self.state.placed[j].is_some();
        let from_last = self.pri.order.iter().rev();
        from_last.filter(placed).map(|&j| j as u32).collect()
    }

    /// The `holders` ([`Solve::budget_holders`]) of strictly lower key than item `h`: the
    /// budget is `h`'s before it is theirs (spec §9.2).
    pub fn budget_below<'b>(&self, h: usize, holders: &'b [u32]) -> &'b [u32] {
        let prio = &self.pri.prio;
        &holders[..holders.partition_point(|&j| prio[j as usize].key > prio[h].key)]
    }

    /// Add the placed partners of the labels `out` that leave: a `keep_with` set leaves as
    /// a whole.
    pub fn add_partners(&self, out: &mut Vec<u32>) {
        for k in 0..out.len() {
            for &m in self.pri.unit(out[k] as usize) {
                if self.state.placed[m].is_some() && !out.contains(&(m as u32)) {
                    out.push(m as u32);
                }
            }
        }
    }

    /// Lower bound of the static cost of any leadered candidate of item `i`.
    pub fn leader_cost_bound(&self, i: usize) -> f64 {
        let w = &self.model.weights;
        let it = &self.model.items[i];
        w.leader + w.leader_length * it.len.leader_min / it.em() + w.position
    }

    /// Run ladder step `si` for item `i`: create its variants/candidates (once) and
    /// return the new candidate ids.
    pub fn ladder_candidates(&mut self, i: usize, si: usize) -> Vec<u32> {
        let level = (si + 1) as u8;
        if self.level_done[i] >= level {
            return self.by_item[i]
                .iter()
                .copied()
                .filter(|&c| self.cands[c as usize].level == level)
                .collect();
        }
        self.level_done[i] = level;
        let step = self.model.ladder[si];
        let item = &self.model.items[i];
        match step {
            Step::Alternatives | Step::Wrap | Step::Truncate | Step::Shrink(_) => {
                let new = labels::ladder_variants(
                    &self.measurer,
                    item,
                    &step,
                    &self.variants[i],
                    &self.model.degrade,
                );
                if new.is_empty() {
                    return vec![];
                }
                let start = self.variants[i].len();
                for mut v in new {
                    v.level = level;
                    self.variants[i].push(v);
                }
                let vis: Vec<usize> = (start..self.variants[i].len()).collect();
                let m = self.models[i];
                self.generate_mode(i, &vis, m, level, true, Reach::First)
            }
            Step::Distant => {
                if self.models[i].has(Models::DISTANT) {
                    return self.ensure_distant(i);
                }
                self.models[i] = self.models[i].with(Models::DISTANT);
                let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                self.generate_mode(i, &vis, Models(Models::DISTANT), level, true, Reach::First)
            }
            Step::Far(f) => {
                // the outer rings of the item's full labels, for an item that found no
                // place nearer (spec §10.1)
                let vis = self.full_labels(i);
                self.generate_mode(i, &vis, Models(Models::DISTANT), level, true, Reach::Far(f))
            }
            Step::Boundary => {
                if self.models[i].has(Models::BOUNDARY) {
                    return vec![];
                }
                self.models[i] = self.models[i].with(Models::BOUNDARY);
                let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                self.generate_mode(i, &vis, Models(Models::BOUNDARY), level, true, Reach::First)
            }
            Step::Omit => vec![],
        }
    }

    /// Whether the label of item `j` is pinned and holds its place against every other
    /// item (spec §10.1): not with `warm_start.pin: "yield"`, where a more important item
    /// may remove it.
    #[inline]
    pub fn holds(&self, j: usize) -> bool {
        self.pinned[j] && !self.model.warm_yield
    }

    /// The warm box of item `i` as a candidate of the ladder variant of its size, when no
    /// level-0 variant has that size (the previous solve degraded the label): the ladder
    /// steps run in order, as the ladder would run them, until one creates a variant of
    /// that size. Like the level-0 warm candidate (`warm_candidate`), it is slider-kind or
    /// distant with a straight leader, and only statically feasible ones count. Computed
    /// once per item.
    pub fn warm_ladder_candidate(&mut self, i: usize) -> Option<u32> {
        if let Some(c) = self.warm_ladder[i] {
            return c;
        }
        self.warm_ladder[i] = Some(None);
        if self.model.is_beyond(i) {
            return None;
        }
        let Some(Some(b)) = self.model.warm.get(&self.model.items[i].id) else {
            return None;
        };
        let b = *b;
        if sized_like(&self.variants[i], 0, &b).is_some() {
            return None;
        }
        let steps = self.model.ladder.clone();
        for (si, step) in steps.iter().enumerate() {
            if *step == Step::Omit {
                break;
            }
            let level = (si + 1) as u8;
            self.ladder_candidates(i, si);
            if !matches!(
                step,
                Step::Alternatives | Step::Wrap | Step::Truncate | Step::Shrink(_)
            ) {
                continue;
            }
            let Some(vi) = sized_like(&self.variants[i], level, &b) else {
                continue;
            };
            let (item, vs) = (&self.model.items[i], &self.variants[i]);
            let c = warm_candidate(self.model, self.obs, self.env, item, vs, (vi, b))?;
            let others = self.by_item[i].iter().map(|&k| &self.cands[k as usize]);
            if out_of_sight(item, &c, others) {
                return None;
            }
            let id = self.cands.len() as u32;
            self.by_item[i].push(id);
            self.cands.push(c);
            self.warm_ladder[i] = Some(Some(id));
            return Some(id);
        }
        None
    }

    /// The warm-start box of item `i` on its slider path, there and nudged along it (steps of
    /// 0.05, 0.1, 0.2, 0.4 and 0.8 em, both ways), as statically feasible level-0 candidates
    /// with their step index; made once.
    pub fn warm_nudges(&mut self, i: usize) -> Vec<(usize, u32)> {
        if let Some(ids) = &self.warm_nudge[i] {
            return ids.clone();
        }
        let mut ids = Vec::new();
        if let Some((vi, rect)) = self.warm_box[i] {
            let item = &self.model.items[i];
            let em = item.em();
            let steps = [0.0, 0.05, 0.1, 0.2, 0.4, 0.8].map(|k| k * em);
            let v = &self.variants[i][vi];
            for (si, mut c) in
                generate::warm_nudges(item, &self.supports[i], vi, v, rect, &steps, self.models[i])
            {
                c.level = 0;
                c.warm = true;
                c.set_variant_shape(v);
                Evaluator::new(self.model, self.obs, self.env).eval(&mut c, v, None);
                if c.feasible {
                    let id = self.cands.len() as u32;
                    self.by_item[i].push(id);
                    self.cands.push(c);
                    ids.push((si, id));
                }
            }
        }
        self.warm_nudge[i] = Some(ids.clone());
        ids
    }

    pub fn now(&self) -> f64 {
        self.env.now_ms()
    }

    /// Poll the host's cancellation request (`Env::cancelled`); once set it stays set.
    /// The solver then stops improving and returns the best valid state so far.
    pub fn poll_cancel(&mut self) -> bool {
        if !self.cancelled && self.env.cancelled() {
            self.cancelled = true;
        }
        self.cancelled
    }

    /// With `prefix` omission (spec §9.2): whether item `i` keeps the prefix going — it is
    /// placed, merged into a group label, out of the window, or has no candidate because a
    /// placed label of a more important item covers its mark (§4.4).
    pub fn in_prefix(&mut self, i: usize) -> bool {
        self.state.placed[i].is_some()
            || matches!(self.reasons[i], Some(Reason::Grouped | Reason::Outside))
            || self.state.mark_covered(i, &self.cands)
    }

    /// With `prefix` omission: the total-order position of the first item from position
    /// `from` on that ends the prefix (see [`Solve::in_prefix`]), the number of items when
    /// none does.
    pub fn prefix_end(&mut self, from: usize) -> usize {
        let mut r = from;
        while r < self.pri.order.len() && self.in_prefix(self.pri.order[r]) {
            r += 1;
        }
        r
    }

    /// With `prefix` omission and labels that may cover the marks of less important items:
    /// the end of the prefix, which moves of placed labels keep (see [`Solve::uncovers`]).
    pub fn prefix_guard(&mut self) -> Option<usize> {
        if self.model.omission == Omission::Prefix && self.state.has_lower() {
            Some(self.prefix_end(0))
        } else {
            None
        }
    }

    /// With `prefix` omission: whether the labels that left the candidates `old` covered
    /// the mark of an item before position `end` of the total order that now ends the
    /// prefix (`buf`: scratch). Moves of placed labels must not do that.
    pub fn uncovers(&mut self, old: &[u32], end: usize, buf: &mut Vec<u32>) -> bool {
        for &c in old {
            self.state.lower_covered(&self.cands[c as usize], buf);
            for &j in buf.iter() {
                let j = j as usize;
                if self.pri.prio[j].rank < end && !self.in_prefix(j) {
                    return true;
                }
            }
        }
        false
    }
}

/// Boxes of rectangular labels that [`raw_candidates`] skips before it builds their
/// candidates, besides those over a mark in `Obstacles::item_occ`.
#[derive(Clone, Copy)]
enum Skip<'a> {
    None,
    /// Those over a placed label in this grid.
    Placed(&'a Occupancy),
    /// Those the test holds for.
    If(&'a dyn Fn(&Rect) -> bool),
}

/// The candidates of `item` for the variants `vis` with `models` (spec §6), before the
/// dynamic filter and the static evaluation, but those in the boxes `skip`; with the number
/// skipped because their box covers an item mark (`Obstacles::item_occ`), and whether `skip`
/// held for any. `beside`: also those beside and in the mark. Distant candidates take the
/// directions `dirs`, and with `far` the rings of the ladder's `distant:f` step.
#[allow(clippy::too_many_arguments)]
fn raw_candidates(
    model: &Model,
    obs: &Obstacles,
    item: &crate::model::Item,
    supports: &Supports,
    variants: &[Variant],
    vis: &[usize],
    beside: bool,
    models: Models,
    level: u8,
    seeds: &[crate::leaders::NearSeed],
    dirs: &[(f64, crate::geom::P)],
    far: Option<f64>,
    skip: Skip,
) -> (Vec<Cand>, u32, bool) {
    // a label that lies in its area or along its line or nowhere (`placement.fallback`:
    // `none`) does not go on a leader either
    let models = if item.own_only() {
        Models(models.0 & !(Models::DISTANT | Models::BOUNDARY))
    } else {
        models
    };
    let item_occ = obs.item_occ.as_ref();
    let placed = match skip {
        Skip::Placed(occ) => Some(occ),
        _ => None,
    };
    // both grids cover the model extent with the same cells: one window serves both
    let shared = match (item_occ, placed) {
        (Some(o), Some(p)) => o.same_cells(p),
        _ => true,
    };
    let tested = item_occ.is_some() || !matches!(skip, Skip::None);
    let dropped = std::cell::Cell::new(0u32);
    let skipped = std::cell::Cell::new(false);
    // `keep` serves non-internal candidates only (internal labels sit on their mark)
    let keep = |vi: usize, r: &Rect| {
        if !tested || !candidates::is_rect_shape(&variants[vi].shape) {
            return true;
        }
        let w = placed.and_then(|occ| occ.window(r));
        if let Some(o) = item_occ {
            let hit = if placed.is_some() && shared {
                w.is_some_and(|w| o.blocked_in(&w))
            } else {
                o.blocked(r)
            };
            if hit {
                dropped.set(dropped.get() + 1);
                return false;
            }
        }
        let hit = match skip {
            Skip::None => false,
            Skip::Placed(occ) => w.is_some_and(|w| occ.blocked_in(&w)),
            Skip::If(f) => f(r),
        };
        skipped.set(skipped.get() || hit);
        !hit
    };
    let stubs = crate::leaders::Stubs::of(model, obs);
    let mut fresh: Vec<Cand> = Vec::new();
    for &vi in vis {
        let v = &variants[vi];
        let start = fresh.len();
        let internal_rank = generate::internal_rank(item, v, models);
        if !beside {
            // (leaders alone)
        } else if item.area.is_some() {
            // area anchors: places inside the polygon; where the label fits nowhere inside,
            // over its edge and beside its outline, or beside the dot of an area that is
            // too small to see (spec §6.5). A pass for leaders alone (the ladder's
            // `distant` and `boundary` steps) makes none of them again.
            let mut inside: Vec<Cand> = Vec::new();
            if let Some(rank) = generate::area_rank(item) {
                generate::area(item, vi, v, rank, &mut inside);
            }
            if inside.is_empty() && item.own_only() {
                // no place inside the area: no label
            } else if inside.is_empty() && item.bare {
                if models.has(Models::ADJACENT) || models.has(Models::SLIDER) {
                    crate::outside::places(model, obs, item, vi, v, &mut fresh);
                }
            } else if inside.is_empty() {
                generate::adjacent(item, supports, vi, v, models, stubs.as_ref(), &mut fresh);
            } else if models.has(Models::ADJACENT)
                || models.has(Models::SLIDER)
                || models.has(Models::INTERNAL)
            {
                fresh.append(&mut inside);
            }
        } else if item.line.is_some() {
            // line anchors: places along the line; beside the dot halfway along it only
            // when the label has none (spec §6.5a)
            let mut along: Vec<Cand> = Vec::new();
            generate::line(item, vi, v, &mut along);
            if along.is_empty() && item.own_only() {
                // no place along the line: no label
            } else if along.is_empty() {
                generate::adjacent(item, supports, vi, v, models, stubs.as_ref(), &mut fresh);
            } else if models.has(Models::ADJACENT)
                || models.has(Models::SLIDER)
                || models.has(Models::INTERNAL)
            {
                fresh.append(&mut along);
            }
        } else {
            generate::adjacent(item, supports, vi, v, models, stubs.as_ref(), &mut fresh);
            if let Some(rank) = internal_rank {
                generate::internal(item, vi, v, rank, &mut fresh);
            }
        }
        if tested {
            let mut w = start;
            for r in start..fresh.len() {
                if fresh[r].kind == Kind::Internal || keep(vi, &fresh[r].rect) {
                    fresh.swap(w, r);
                    w += 1;
                }
            }
            fresh.truncate(w);
        }
        if models.has(Models::DISTANT) {
            crate::leaders::distant(model, seeds, item, vi, v, dirs, far, &keep, &mut fresh);
        }
    }
    if models.has(Models::BOUNDARY) {
        crate::boundary::boundary_candidates(model, obs, item, variants, vis, &keep, &mut fresh);
    }
    for c in &mut fresh {
        c.level = level;
        c.set_variant_shape(&variants[c.variant as usize]);
    }
    (fresh, dropped.get(), skipped.get())
}

/// Static evaluation and pruning of an item's fresh candidates (spec §6.7): feasible ones
/// costing more than `prune_factor × best + 1` are dropped.
fn evaluate_and_prune(
    model: &Model,
    obs: &Obstacles,
    env: &dyn Env,
    variants: &[Variant],
    mut fresh: Vec<Cand>,
) -> Vec<Cand> {
    let mut ev = Evaluator::new(model, obs, env);
    // a candidate stops at its first violation, unless its cost is listed all the same
    // (`output.include`)
    let listed = model.output.candidates;
    for c in &mut fresh {
        let v = &variants[c.variant as usize];
        if listed {
            ev.eval(c, v, None);
        } else {
            ev.eval_usable(c, v);
        }
    }
    let best = fresh
        .iter()
        .filter(|c| c.feasible)
        .map(|c| c.cost)
        .fold(f64::INFINITY, f64::min);
    if best.is_finite() {
        let lim = model.placement.prune_factor * best.abs() + 1.0 + best.min(0.0);
        fresh.retain(|c| !c.feasible || c.cost <= lim);
    }
    fresh
}

/// The variant of ladder level `level` that the warm-start box `b` is the box of: the
/// nearest in size, with width and height within 0.5 px (the first of equally near ones).
fn sized_like(variants: &[Variant], level: u8, b: &Rect) -> Option<usize> {
    let mut best: Option<(f64, usize)> = None;
    for (k, v) in variants.iter().enumerate() {
        let (dw, dh) = ((v.w - b.w()).abs(), (v.h - b.h()).abs());
        if v.level == level
            && dw <= 0.5
            && dh <= 0.5
            && best.is_none_or(|(d, _)| dw + dh < d - 1e-9)
        {
            best = Some((dw + dh, k));
        }
    }
    best.map(|(_, k)| k)
}

/// The level-0 variant of an item's warm-start box and the box; none for the
/// non-representative members of a group.
fn warm_variant(
    model: &Model,
    item: &crate::model::Item,
    variants: &[Variant],
) -> Option<(usize, Rect)> {
    if model.is_group_member(item.index) || model.is_beyond(item.index) {
        return None;
    }
    let Some(Some(b)) = model.warm.get(&item.id) else {
        return None;
    };
    Some((sized_like(variants, 0, b)?, *b))
}

/// Whether the warm-start box `c` of an area or a line has gone out of view while one of the
/// item's `others` lies in view (spec §6.7).
fn out_of_sight<'a>(
    item: &crate::model::Item,
    c: &Cand,
    mut others: impl Iterator<Item = &'a Cand>,
) -> bool {
    item.view.is_some_and(|view| {
        !view.touches(&c.rect) && others.any(|o| o.feasible && view.contains_rect(&o.rect))
    })
}

/// The warm-start box `rect` of an item as an extra candidate of its variant `vi`: the first
/// statically feasible one that it can be (see [`generate::warm`]).
fn warm_candidate(
    model: &Model,
    obs: &Obstacles,
    env: &dyn Env,
    item: &crate::model::Item,
    variants: &[Variant],
    (vi, rect): (usize, Rect),
) -> Option<Cand> {
    let v = &variants[vi];
    let made = generate::warm(model, obs, item, vi, v, rect).into_iter();
    made.map(|mut c| {
        c.warm = true;
        c.pin = model.pins(item.index) && !model.warm_yield;
        c.set_variant_shape(v);
        Evaluator::new(model, obs, env).eval(&mut c, v, None);
        c
    })
    .find(|c| c.feasible)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::BasicEnv;
    use la_expr::det_math::Pcg32;
    use serde_json::json;

    /// A crowd of `n` points, whose labels may cover less important marks at a cost.
    fn crowd(n: usize) -> serde_json::Value {
        let mut rng = Pcg32::new(3);
        let mut any = |k: u32| rng.next_below(k);
        let items: Vec<_> = (0..n)
            .map(|i| {
                let mark = if i % 3 == 0 {
                    json!({"shape": "rect", "w": 9, "h": 5})
                } else {
                    json!({"shape": "circle", "r": 1 + any(5)})
                };
                json!({"id": format!("i{i}"), "priority": any(6),
                       "anchor": {"type": "point", "x": any(400), "y": any(300), "mark": mark},
                       "label": {"type": "text", "text": "a", "width": 20 + any(30), "height": 11}})
            })
            .collect();
        json!({"canvas": {"width": 400, "height": 300}, "items": items,
               "avoid": {"label": {"lower_items": 10}}})
    }

    /// The tests of a box that spare building its candidate reject none that the tests of the
    /// candidate accept.
    #[test]
    fn a_skipped_box_has_no_usable_candidate() {
        let p = crowd(150);
        let m = crate::model::build(&p, &BasicEnv).unwrap();
        let measurer = Measurer::new(crate::fonts::bundled_fonts(), &BasicEnv, &m.shaping);
        let variants: Vec<_> = (m.items.iter())
            .map(|it| labels::base_variants(&measurer, it))
            .collect();
        let pri = crate::priority::compute(&m, &p, &variants, &BasicEnv);
        let obs = crate::obstacles::prepare(&m, 12.0).unwrap();
        assert!(obs.item_occ.is_none());
        let mut s = Solve::new(&m, &obs, &BasicEnv, &pri, measurer, variants);
        s.generate_level0();
        greedy::run(&mut s);
        let (mut marks, mut labels, mut usable) = (0, 0, 0);
        for id in 0..s.cands.len() as u32 {
            s.ensure_eval(id);
            let c = &s.cands[id as usize];
            let i = c.item as usize;
            let key = pri.prio[i].key;
            if c.kind == Kind::Internal || c.lshape.is_some() {
                continue;
            }
            let covers = obs.covers_mark(&m, i, &c.rect);
            let in_way = s.state.label_in_way(&c.rect, i, key, &s.cands);
            let mine = |j: usize| pri.prio[j].key <= key;
            let blocked = s.state.first_conflict(c, &s.cands, &obs, i, mine).is_some();
            assert!(!(covers && c.feasible) && !(in_way && !blocked), "{c:?}");
            marks += usize::from(covers);
            labels += usize::from(in_way);
            usable += usize::from(c.feasible && !blocked);
        }
        assert!(
            marks > 500 && labels > 500 && usable > 100,
            "{marks} {labels} {usable}"
        );
    }
}
