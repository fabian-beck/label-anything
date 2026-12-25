//! Solver pipeline (spec §10): candidates → greedy with ladder → local search →
//! verification.

pub mod align;
pub mod column;
pub mod fan;
pub mod greedy;
pub mod local;
pub mod repair;
pub mod state;
pub mod verify;

use crate::candidates::{self, Cand, Kind};
use crate::cost::Evaluator;
use crate::env::Env;
use crate::generate::{self, Supports};
use crate::geom::Rect;
use crate::index::StaticIndex;
use crate::labels::{self, Measurer, Variant};
use crate::math::maxf;
use crate::model::opts::{Models, Step};
use crate::model::Model;
use crate::obstacles::Obstacles;
use crate::priority::Priorities;
use state::LowerMarks;
use state::State;

/// Why an item ended up unplaced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    OmittedByPriority,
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
/// ones, or the first ones found by [`Solve::feasible_unfiltered`]).
pub const EXPLAIN_CANDIDATES: usize = 5;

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
    /// Whether [`Solve::complete`] has run for an item without a label: all places it can
    /// have are among its candidates.
    pub exhausted: Vec<bool>,
    /// Whether the pruning dropped a place of an item (spec §6.7).
    pruned: Vec<bool>,
    /// The labels after the greedy pass, whose places its candidates were filtered by
    /// (spec §6.7).
    pub first: Vec<Option<u32>>,
    /// Candidates of each item dropped during generation because their box covers an item
    /// mark (reported as `items` among the blocking classes).
    pub static_dropped: Vec<u32>,
    /// The warm-start candidate of each item (see `Solve::generate_warm`).
    pub warm_cand: Vec<Option<u32>>,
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
    /// Statically feasible candidates of unplaced items that the placed-label filter had
    /// dropped (see [`Solve::feasible_unfiltered`]); explanations only.
    pub blocked_feasible: Vec<Vec<Cand>>,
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
                    LowerMarks::new(
                        model.items.iter().map(|it| it.shape.clone()).collect(),
                        (0..n).map(|k| model.group_rep(k)).collect(),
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
            exhausted: vec![false; n],
            pruned: vec![false; n],
            first: vec![None; n],
            warm_cand: vec![None; n],
            pinned: vec![false; n],
            warm_ladder: vec![None; n],
            warm_box: vec![None; n],
            warm_nudge: vec![None; n],
            static_dropped: vec![0; n],
            far_dirs: [&distant_dirs[..], &refined_dirs[..]].concat(),
            distant_dirs,
            refined_dirs,
            refined: vec![false; n],
            supports: (0..n).map(|_| Supports::new()).collect(),
            seeds: vec![None; n],
            blocked_feasible: vec![Vec::new(); n],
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
    /// those of its variants, then those of the fallback search that ran for it. For
    /// [`Solve::complete`], and for the explanation of an omitted item (spec §9.3) whose
    /// kept candidates all violate a static hard constraint: it was blocked by placed
    /// labels when one of these exists.
    pub fn feasible_unfiltered(&mut self, i: usize, k: usize) -> Vec<Cand> {
        let item = &self.model.items[i];
        let models = self.models[i];
        self.ensure_seeds(i, models);
        let mut ev = Evaluator::new(self.model, self.obs, self.env);
        let mut out = Vec::new();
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
                let (seeds, dirs, far) = rays(
                    &self.seeds[i],
                    &self.distant_dirs,
                    &self.refined_dirs,
                    &self.far_dirs,
                    reach,
                );
                let (fresh, _) = raw_candidates(
                    self.model,
                    self.obs,
                    item,
                    &self.supports[i],
                    &self.variants[i],
                    &[vi],
                    m,
                    v.level,
                    seeds,
                    dirs,
                    far,
                    None,
                );
                for mut c in fresh {
                    ev.eval_usable(&mut c, v);
                    if c.feasible {
                        out.push(c);
                        if out.len() == k {
                            return out;
                        }
                    }
                }
            }
        }
        out
    }

    /// Give item `i` all its places (spec §10.2): every statically feasible candidate,
    /// those that the pruning and the placed-label filter of §6.7 dropped included; for an
    /// item without a label, over the whole ladder.
    pub fn complete(&mut self, i: usize) {
        if self.model.is_group_member(i) || self.model.is_beyond(i) {
            return;
        }
        let placed = self.state.placed[i];
        if placed.is_none() {
            for si in 0..self.model.ladder.len() {
                if self.level_done[i] as usize <= si {
                    self.ladder_candidates(i, si);
                }
                if self.model.ladder[si] == Step::Distant {
                    self.refine_distant(i, (si + 1) as u8);
                }
            }
        }
        self.exhausted[i] |= placed.is_none();
        self.distant_pending[i] = false;
        let all = self.feasible_unfiltered(i, usize::MAX);
        let cands = &self.cands;
        // (the rejected ones stay for the explanation of an omitted item, spec §9.3)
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
        // which can move it, generates them again (`complete`). The occupancy grid rejects
        // most of them before their leaders are built; the exact test below decides the rest.
        let key_i = self.pri.prio[i].key;
        let filter = self.state.n_placed > 0;
        let quick = filter
            && self.obs.dynamic.label_labels.is_hard()
            && self.state.max_placed_key().is_some_and(|k| k <= key_i);
        let (mut fresh, dropped) = raw_candidates(
            self.model,
            self.obs,
            item,
            &self.supports[i],
            &self.variants[i],
            vis,
            models,
            level,
            seeds,
            dirs,
            far,
            quick.then(|| self.state.occupancy()),
        );
        self.static_dropped[i] += dropped;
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
        if !lazy {
            let pruned;
            (fresh, pruned) =
                evaluate_and_prune(self.model, self.obs, self.env, &self.variants[i], fresh);
            self.pruned[i] |= pruned;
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
        // alone: generated per item (in parallel with the `parallel` feature, unless the
        // host evaluates costs itself) and numbered in item order
        let (model, obs, variants, dirs, supports) = (
            self.model,
            self.obs,
            &self.variants,
            &self.distant_dirs,
            &self.supports,
        );
        let models: Vec<Models> = self
            .models
            .iter()
            .map(|m| Models(m.0 & !Models::DISTANT))
            .collect();
        type Generated = ((Vec<Cand>, bool), u32, Option<Cand>);
        let per_item = |env: &dyn Env, i: usize| -> Generated {
            if model.is_group_member(i) || model.is_beyond(i) {
                return ((Vec::new(), false), 0, None);
            }
            let item = &model.items[i];
            let vis: Vec<usize> = (0..variants[i].len()).collect();
            let (fresh, dropped) = raw_candidates(
                model,
                obs,
                item,
                &supports[i],
                &variants[i],
                &vis,
                models[i],
                0,
                &[],
                dirs,
                None,
                None,
            );
            let kept = evaluate_and_prune(model, obs, env, &variants[i], fresh);
            let warm = warm_candidate(model, obs, env, item, &variants[i])
                .filter(|c| !out_of_sight(item, c, kept.0.iter()));
            (kept, dropped, warm)
        };
        // (without host costs the evaluation does not use the environment; the host is asked
        // for a cancellation between parts of the items)
        let host_costs = self.env.has_cost_callback();
        let part = if host_costs {
            1
        } else {
            16 * crate::par::threads()
        };
        let mut generated: Vec<Generated> = Vec::with_capacity(n);
        while generated.len() < n && !self.env.cancelled() {
            let from = generated.len();
            if host_costs {
                generated.push(per_item(self.env, from));
            } else {
                let of = |k| per_item(&crate::env::BasicEnv, from + k);
                generated.extend(crate::par::map(part.min(n - from), of));
            }
        }
        self.cancelled |= generated.len() < n;
        for (i, ((kept, pruned), dropped, warm)) in generated.into_iter().enumerate() {
            self.pruned[i] = pruned;
            self.warm_box[i] = warm_variant(self.model, &self.model.items[i], &self.variants[i]);
            self.distant_pending[i] = self.models[i].has(Models::DISTANT);
            self.static_dropped[i] += dropped;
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
                for i in 0..n {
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
                        if rest.0 != 0 {
                            let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                            self.generate(i, &vis, rest, 0);
                        }
                    }
                }
            }
        }
        self.n_level0 = self.cands.len();
        self.cand_ix = StaticIndex::new(
            self.cands.iter().map(|c| c.bbox()).collect(),
            &self.model.extent,
            self.obs.index_cell,
        );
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

    /// Soft costs of candidate `c` of item `i` against the placed labels and leaders
    /// (`State::dynamic_cost`).
    #[inline]
    pub fn dynamic_cost(&mut self, i: usize, c: u32) -> f64 {
        self.state
            .dynamic_cost(&self.cands[c as usize], &self.cands, self.obs, i)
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
            let item = &self.model.items[i];
            let v = &self.variants[i][vi];
            let mut c = generate::warm(self.model, item, vi, v, b)?;
            c.warm = true;
            c.pin = self.model.pins(i) && !self.model.warm_yield;
            c.level = level;
            c.set_variant_shape(v);
            Evaluator::new(self.model, self.obs, self.env).eval(&mut c, v, None);
            let others = self.by_item[i].iter().map(|&k| &self.cands[k as usize]);
            if !c.feasible || out_of_sight(item, &c, others) {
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

    /// The warm-start box of item `i` nudged along its slider path (steps of 0.05, 0.1,
    /// 0.2, 0.4 and 0.8 em, both ways), as statically feasible level-0 candidates with
    /// their step index; made once.
    pub fn warm_nudges(&mut self, i: usize) -> Vec<(usize, u32)> {
        if let Some(ids) = &self.warm_nudge[i] {
            return ids.clone();
        }
        let mut ids = Vec::new();
        if let Some((vi, rect)) = self.warm_box[i] {
            let item = &self.model.items[i];
            let em = item.em();
            let steps = [0.05 * em, 0.1 * em, 0.2 * em, 0.4 * em, 0.8 * em];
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
        if self.model.omission == crate::model::opts::Omission::Prefix && self.state.has_lower() {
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

/// The candidates of `item` for the variants `vis` with `models` (spec §6), before the
/// dynamic filter and the static evaluation, with the number skipped because their box
/// covers an item mark (`Obstacles::item_occ`). With `placed` (the occupancy of placed
/// labels of higher or equal priority, when labels must not overlap), boxes over a placed
/// label are skipped as well, before their leaders are built. Distant candidates take the
/// directions `dirs`, and with `far` the rings of the ladder's `distant:f` step.
#[allow(clippy::too_many_arguments)]
fn raw_candidates(
    model: &Model,
    obs: &Obstacles,
    item: &crate::model::Item,
    supports: &Supports,
    variants: &[Variant],
    vis: &[usize],
    models: Models,
    level: u8,
    seeds: &[crate::leaders::NearSeed],
    dirs: &[(f64, crate::geom::P)],
    far: Option<f64>,
    placed: Option<&crate::grid::occupancy::Occupancy>,
) -> (Vec<Cand>, u32) {
    // a label that lies in its area or along its line or nowhere (`placement.fallback`:
    // `none`) does not go on a leader either
    let models = if item.own_only() {
        Models(models.0 & !(Models::DISTANT | Models::BOUNDARY))
    } else {
        models
    };
    let item_occ = obs.item_occ.as_ref();
    // both grids cover the model extent with the same cells: one window serves both
    let shared = match (item_occ, placed) {
        (Some(o), Some(p)) => o.same_cells(p),
        _ => true,
    };
    let dropped = std::cell::Cell::new(0u32);
    // `keep` serves non-internal candidates only (internal labels sit on their mark)
    let keep = |vi: usize, r: &Rect| {
        if !(placed.is_some() || item_occ.is_some())
            || !candidates::is_rect_shape(&variants[vi].shape)
        {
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
        !placed.is_some_and(|occ| w.is_some_and(|w| occ.blocked_in(&w)))
    };
    let stubs = crate::leaders::Stubs::of(model, obs);
    let mut fresh: Vec<Cand> = Vec::new();
    for &vi in vis {
        let v = &variants[vi];
        let start = fresh.len();
        let internal_rank = generate::internal_rank(item, v, models);
        if item.area.is_some() {
            // area anchors: places inside the polygon; beside the dot at the pole only
            // when the label fits nowhere inside (spec §6.5). A pass for leaders alone
            // (the ladder's `distant` and `boundary` steps) makes none of them again.
            let mut inside: Vec<Cand> = Vec::new();
            if let Some(rank) = generate::area_rank(item) {
                generate::area(item, vi, v, rank, &mut inside);
            }
            if inside.is_empty() && item.own_only() {
                // no place inside the area: no label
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
        if placed.is_some() || item_occ.is_some() {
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
    (fresh, dropped.get())
}

/// Static evaluation and pruning of an item's fresh candidates (spec §6.7): feasible ones
/// costing more than `prune_factor × best + 1` are dropped. The candidates left, and whether
/// any was dropped.
fn evaluate_and_prune(
    model: &Model,
    obs: &Obstacles,
    env: &dyn Env,
    variants: &[Variant],
    mut fresh: Vec<Cand>,
) -> (Vec<Cand>, bool) {
    let made = fresh.len();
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
    let pruned = fresh.len() < made;
    (fresh, pruned)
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

/// The warm-start box of an item as an extra level-0 candidate (when statically
/// feasible), for the variant of the same size.
fn warm_candidate(
    model: &Model,
    obs: &Obstacles,
    env: &dyn Env,
    item: &crate::model::Item,
    variants: &[Variant],
) -> Option<Cand> {
    let Some(Some(b)) = model.warm.get(&item.id) else {
        return None;
    };
    let vi = sized_like(variants, 0, b)?;
    let v = &variants[vi];
    let mut c = generate::warm(model, item, vi, v, *b)?;
    c.warm = true;
    c.pin = model.pins(item.index) && !model.warm_yield;
    c.level = 0;
    c.set_variant_shape(v);
    Evaluator::new(model, obs, env).eval(&mut c, v, None);
    c.feasible.then_some(c)
}
