//! Solver pipeline (spec §10): candidates → greedy with ladder → local search →
//! verification.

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
    /// Items whose leader search was refined (see [`Solve::refine_distant`]).
    pub refined: Vec<u8>,
    /// Candidates of each item dropped during generation because their box covers an item
    /// mark (reported as `items` among the blocking classes).
    pub static_dropped: Vec<u32>,
    /// Whether the pruning of §6.7 dropped a level-0 candidate of each item other than a
    /// distant one: only then can the item's regenerated level-0 candidates hold one of
    /// its models at level 0 that it does not have.
    pub pruned_level0: Vec<bool>,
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
    /// Support points of each item's mark for adjacent and slider candidates, once needed.
    pub supports: Vec<Supports>,
    /// Free-space seeds near each item (`leaders::item_seeds`), once needed.
    pub seeds: Vec<Option<Vec<crate::leaders::NearSeed>>>,
    /// Statically feasible candidates of unplaced items that the placed-label filter had
    /// dropped (see [`Solve::feasible_unfiltered`]); explanations only.
    pub blocked_feasible: Vec<Vec<Cand>>,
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
                model.items.iter().map(|it| it.len.label_gap()).collect(),
                if model.leaders.min_angle_between > 0.0 {
                    la_expr::det_math::cos_deg(model.leaders.min_angle_between)
                } else {
                    1.0
                },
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
            refined: vec![0; n],
            warm_cand: vec![None; n],
            pinned: vec![false; n],
            warm_ladder: vec![None; n],
            warm_box: vec![None; n],
            warm_nudge: vec![None; n],
            static_dropped: vec![0; n],
            pruned_level0: vec![false; n],
            distant_dirs: crate::leaders::distant_dirs(model),
            supports: (0..n).map(|_| Supports::new()).collect(),
            seeds: vec![None; n],
            blocked_feasible: vec![Vec::new(); n],
            iterations: 0,
            time_guard_hit: false,
            cancelled: false,
        }
    }

    /// The variant of placed item `j` in a column (fan or boundary, spec §6.6, §6.8): its
    /// placed one, at full size with `full` when the ladder shrank it.
    pub fn column_variant(&self, j: usize, c: u32, full: bool) -> usize {
        let v = self.cands[c as usize].variant as usize;
        if full {
            labels::full_size(&self.variants[j], v)
        } else {
            v
        }
    }

    /// Whether a placed label among `members` is shrunk: a column takes them at full size
    /// first, and with their placed sizes only when that column fails (spec §6.6, §6.8).
    pub fn any_shrunk(&self, members: &[usize]) -> bool {
        members.iter().any(|&j| {
            self.state.placed[j].is_some_and(|c| {
                self.column_variant(j, c, true) != self.column_variant(j, c, false)
            })
        })
    }

    /// Generate and evaluate candidates for the variants `vis` of item `i` with `models`.
    pub fn generate(&mut self, i: usize, vis: &[usize], models: Models, level: u8) -> Vec<u32> {
        if self.model.is_group_member(i) || self.model.is_beyond(i) {
            return vec![];
        }
        self.generate_mode(i, vis, models, level, false)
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

    /// Up to `k` statically feasible candidates of item `i` among those that the
    /// placed-label filter of
    /// [`Solve::generate_mode`] may have dropped, generated again without that filter, in
    /// generation order: the distant candidates and the models added by ladder steps of the
    /// item's level-0 variants, and every candidate of its ladder variants. For the
    /// explanation of an omitted item (spec §9.3) whose kept candidates all violate a
    /// static hard constraint: it was blocked by placed labels when one of these exists.
    pub fn feasible_unfiltered(&mut self, i: usize, k: usize) -> Vec<Cand> {
        let item = &self.model.items[i];
        let models = self.models[i];
        self.ensure_seeds(i, models);
        // level-0 variants: their adjacent, slider, internal and boundary candidates were
        // generated before any label was placed (all kept); distant candidates on demand
        let level0 = Models((models.0 & !item.models.0) | (models.0 & Models::DISTANT));
        let mut ev = Evaluator::new(self.model, self.obs, self.env);
        let mut out = Vec::new();
        for vi in 0..self.variants[i].len() {
            let v = &self.variants[i][vi];
            let m = if v.level == 0 { level0 } else { models };
            if m.0 == 0 {
                continue;
            }
            let (fresh, _) = raw_candidates(
                self.model,
                self.obs,
                item,
                &self.supports[i],
                &self.variants[i],
                &[vi],
                m,
                v.level,
                self.seeds[i].as_deref().unwrap_or(&[]),
                &self.distant_dirs,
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
        out
    }

    /// The level-0 candidates of item `i` that the pruning of §6.7 dropped: generated
    /// again (without distant ones) and statically feasible, none equal to one the item
    /// has. They are not added to the candidates.
    pub fn unpruned_level0(&self, i: usize) -> Vec<Cand> {
        let fresh = self.regenerated_level0(i);
        self.usable_unpruned(i, fresh)
    }

    /// The level-0 candidates of item `i` generated again (without distant ones), none
    /// equal to one the item has, not evaluated yet: those the pruning of §6.7 dropped.
    pub fn regenerated_level0(&self, i: usize) -> Vec<Cand> {
        let item = &self.model.items[i];
        let models = Models(self.models[i].0 & !Models::DISTANT);
        let vis: Vec<usize> = (0..self.variants[i].len())
            .filter(|&v| self.variants[i][v].level == 0)
            .collect();
        let (fresh, _) = raw_candidates(
            self.model,
            self.obs,
            item,
            &self.supports[i],
            &self.variants[i],
            &vis,
            models,
            0,
            &[],
            &self.distant_dirs,
            None,
        );
        fresh
            .into_iter()
            .filter(|c| {
                !self.by_item[i].iter().any(|&k| {
                    let o = &self.cands[k as usize];
                    o.variant == c.variant && o.kind == c.kind && o.rect == c.rect
                })
            })
            .collect()
    }

    /// The candidates of `fresh` (regenerated candidates of item `i`) that are statically
    /// feasible once evaluated.
    pub fn usable_unpruned(&self, i: usize, fresh: Vec<Cand>) -> Vec<Cand> {
        let mut ev = Evaluator::new(self.model, self.obs, self.env);
        let mut out = Vec::new();
        for mut c in fresh {
            let v = &self.variants[i][c.variant as usize];
            ev.eval_usable(&mut c, v);
            if c.feasible {
                out.push(c);
            }
        }
        out
    }

    /// Statically evaluate candidate `cid` if it is not evaluated yet.
    pub fn ensure_eval(&mut self, cid: u32) {
        if self.cands[cid as usize].evaluated {
            return;
        }
        let c = &mut self.cands[cid as usize];
        let v = &self.variants[c.item as usize][c.variant as usize];
        Evaluator::new(self.model, self.obs, self.env).eval(c, v, None);
    }

    /// `lazy`: skip static evaluation and pruning (ladder candidates; see `ensure_eval`).
    pub fn generate_mode(
        &mut self,
        i: usize,
        vis: &[usize],
        models: Models,
        level: u8,
        lazy: bool,
    ) -> Vec<u32> {
        let item = &self.model.items[i];
        self.ensure_seeds(i, models);
        // While labels are placed (ladder steps, on-demand distant candidates), candidates
        // blocked (hard) by a placed label or leader of higher or equal priority are
        // dropped (spec §6.7): they cannot be used while that label stays, and they can
        // never be evict_lower targets or witnesses of a priority inversion (those only
        // involve strictly lower-priority labels). The occupancy grid rejects most of them
        // before their leaders are built; the exact test below decides the rest.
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
            self.seeds[i].as_deref().unwrap_or(&[]),
            &self.distant_dirs,
            quick.then(|| self.state.occupancy()),
        );
        self.static_dropped[i] += dropped;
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
            (fresh, pruned) = evaluate_and_prune(
                self.model,
                self.obs,
                self.env,
                &self.variants[i],
                vis,
                fresh,
            );
            self.pruned_level0[i] |= pruned && level == 0;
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
        let per_item = |env: &dyn Env, i: usize| -> (Vec<Cand>, u32, Option<Cand>, bool) {
            if model.is_group_member(i) || model.is_beyond(i) {
                return (Vec::new(), 0, None, false);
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
            );
            let (kept, pruned) = evaluate_and_prune(model, obs, env, &variants[i], &vis, fresh);
            (
                kept,
                dropped,
                warm_candidate(model, obs, env, item, &variants[i]),
                pruned,
            )
        };
        let generated: Vec<(Vec<Cand>, u32, Option<Cand>, bool)> = if self.env.has_cost_callback() {
            let env = self.env;
            (0..n).map(|i| per_item(env, i)).collect()
        } else {
            // without host callbacks the evaluation does not use the environment
            crate::par::map(n, |i| per_item(&crate::env::BasicEnv, i))
        };
        for (i, (kept, dropped, warm, pruned)) in generated.into_iter().enumerate() {
            self.pruned_level0[i] = pruned;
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

    /// PROTOTYPE: more distant candidates of item `i` at ladder level `level`, in
    /// directions between those of the first batch (once per item).
    pub fn refine_distant(&mut self, i: usize, level: u8) -> Vec<u32> {
        use crate::model::opts::LeaderStyle;
        let modes = std::env::var("LA_REF").unwrap_or_default();
        let mode = modes
            .split(',')
            .nth(self.refined[i] as usize)
            .unwrap_or("")
            .to_string();
        if mode.is_empty()
            || !matches!(
                self.model.leaders.style,
                LeaderStyle::Straight | LeaderStyle::Curved
            )
            || self.model.is_group_member(i)
            || self.model.is_beyond(i)
        {
            return vec![];
        }
        if let Ok(g) = std::env::var("LA_GATE") {
            let mut it = g.split(',').map(|x| x.parse::<usize>().unwrap_or(0));
            let (lo, hi) = (it.next().unwrap_or(0), it.next().unwrap_or(usize::MAX));
            let first = self.by_item[i]
                .iter()
                .filter(|&&k| self.cands[k as usize].kind == Kind::Distant)
                .count();
            if self.refined[i] == 0 && (first < lo || first >= hi) {
                return vec![];
            }
        }
        self.refined[i] += 1;
        let item = &self.model.items[i];
        let mut dirs: Vec<(f64, crate::geom::P)> = Vec::new();
        if mode.contains("gap") {
            // the middle of the widest gaps between the neighbouring marks
            let c = item.shape.reference();
            let bb = item.shape.bbox();
            let reach = item.len.max_distance + bb.w().max(bb.h()) * 0.5;
            let mut ids = Vec::new();
            self.obs
                .item_index
                .query(&Rect::from_center(c, reach, reach), &mut ids);
            // (pseudo-angle, unit vector) of every neighbour
            let mut ns: Vec<(f64, crate::geom::P)> = Vec::new();
            for id in ids {
                let j = id as usize;
                if j == i
                    || (self.model.group_rep(j).is_some()
                        && self.model.group_rep(j) == self.model.group_rep(i))
                {
                    continue;
                }
                let v = self.model.items[j].shape.reference() - c;
                let l = crate::math::len2d(v.x, v.y);
                if l < 1e-9 || l > reach {
                    continue;
                }
                let u = crate::geom::P::new(v.x / l, v.y / l);
                let p = u.y / (u.x.abs() + u.y.abs());
                let pa = if u.x >= 0.0 { p } else { 2.0 - p };
                ns.push((pa, u));
            }
            crate::sort::sort_by(&mut ns, |a, b| crate::math::cmp_f64(a.0, b.0));
            let n = ns.len();
            let mut gaps: Vec<(f64, usize, crate::geom::P)> = Vec::new();
            for k in 0..n {
                let (a, b) = (ns[k].1, ns[(k + 1) % n].1);
                let dot = a.x * b.x + a.y * b.y;
                let cross = a.x * b.y - a.y * b.x;
                // width key, monotone in the gap's angle from a to b (increasing pseudo-angle)
                let (w, m) = if n == 1 {
                    (4.0, crate::geom::P::new(-a.x, -a.y))
                } else if cross > 0.0 || (cross == 0.0 && dot > 0.0) {
                    (1.0 - dot, a + b)
                } else {
                    (3.0 + dot, crate::geom::P::new(-(a.x + b.x), -(a.y + b.y)))
                };
                let l = crate::math::len2d(m.x, m.y);
                let m = if l < 1e-9 {
                    crate::geom::P::new(-a.y, a.x)
                } else {
                    crate::geom::P::new(m.x / l, m.y / l)
                };
                gaps.push((w, k, m));
            }
            crate::sort::sort_by(&mut gaps, |a, b| {
                crate::math::cmp_f64(b.0, a.0).then(a.1.cmp(&b.1))
            });
            let take: usize = std::env::var("LA_GAPS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(8);
            dirs.extend(gaps.iter().take(take).map(|g| (0.0, g.2)));
        }
        if mode.contains("half") {
            let n = self.model.placement.distant_directions.max(4);
            dirs.extend((0..n).map(|k| {
                let t = 360.0 * (k as f64 + 0.5) / n as f64;
                (t, crate::geom::dir_of(t))
            }));
        }
        if mode.contains("quarter") {
            let n = 2 * self.model.placement.distant_directions.max(4);
            dirs.extend((0..n).map(|k| {
                let t = 360.0 * (k as f64 + 0.5) / n as f64;
                (t, crate::geom::dir_of(t))
            }));
        }
        let envn = |k: &str, d: usize| -> usize {
            std::env::var(k)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(d)
        };
        if mode.contains("dense") {
            let n = envn("LA_DN", 64);
            dirs.extend((0..n).map(|k| {
                let t = 360.0 * (k as f64 + 0.5) / n as f64;
                (t, crate::geom::dir_of(t))
            }));
            crate::leaders::RINGS.with(|r| r.set(Some(envn("LA_DR", 8))));
        }
        if dirs.is_empty() {
            return vec![];
        }
        let first = std::mem::replace(&mut self.distant_dirs, dirs);
        let seeds = self.seeds[i].replace(Vec::new());
        let vis: Vec<usize> = (0..self.variants[i].len()).collect();
        let ids = self.generate_mode(i, &vis, Models(Models::DISTANT), level, true);
        self.distant_dirs = first;
        self.seeds[i] = seeds;
        crate::leaders::RINGS.with(|r| r.set(None));
        ids
    }

    /// Soft costs of candidate `c` of item `i` against the placed labels and leaders
    /// (`State::dynamic_cost`).
    #[inline]
    pub fn dynamic_cost(&mut self, i: usize, c: u32) -> f64 {
        self.state.dynamic_cost(
            &self.cands[c as usize],
            &self.cands,
            self.obs,
            self.model.leaders.width,
            i,
        )
    }

    /// Whether `priority.budget.max_labels` labels are placed.
    #[inline]
    pub fn label_cap_reached(&self) -> bool {
        self.model
            .max_labels
            .is_some_and(|m| self.state.n_placed >= m)
    }

    /// Whether the budget (`priority.budget`: `max_labels` and `max_ink_fraction`) allows
    /// one more label with the box of `c`, once the labels of the placed items `removed`
    /// are removed.
    pub fn budget_allows(&self, c: &Cand, removed: &[u32]) -> bool {
        if let Some(m) = self.model.max_labels {
            if self.state.n_placed + 1 > m + removed.len() {
                return false;
            }
        }
        if let (Some(f), Some(whole)) = (self.model.max_ink_fraction, self.model.ink_area()) {
            let mut area = self.state.label_area_sum;
            for &j in removed {
                area -= self.cands[self.state.placed[j as usize].unwrap() as usize]
                    .rect
                    .area();
            }
            if (area + c.rect.area()) / whole.max(1e-9) > f {
                return false;
            }
        }
        true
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
                    self.model.degrade.min_scale,
                    self.model.degrade.wrap_max_lines,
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
                self.generate_mode(i, &vis, m, level, true)
            }
            Step::Distant => {
                if self.models[i].has(Models::DISTANT) {
                    return self.ensure_distant(i);
                }
                self.models[i] = self.models[i].with(Models::DISTANT);
                let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                self.generate_mode(i, &vis, Models(Models::DISTANT), level, true)
            }
            Step::Boundary => {
                if self.models[i].has(Models::BOUNDARY) {
                    return vec![];
                }
                self.models[i] = self.models[i].with(Models::BOUNDARY);
                let vis: Vec<usize> = (0..self.variants[i].len()).collect();
                self.generate_mode(i, &vis, Models(Models::BOUNDARY), level, true)
            }
            _ => vec![],
        }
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
        let same = |v: &Variant| (v.w - b.w()).abs() <= 0.5 && (v.h - b.h()).abs() <= 0.5;
        if self.variants[i].iter().any(|v| v.level == 0 && same(v)) {
            return None;
        }
        let steps = self.model.ladder.clone();
        for (si, step) in steps.iter().enumerate() {
            match step {
                Step::Omit => break,
                Step::EvictLower => continue,
                _ => {}
            }
            let level = (si + 1) as u8;
            self.ladder_candidates(i, si);
            if !matches!(
                step,
                Step::Alternatives | Step::Wrap | Step::Truncate | Step::Shrink(_)
            ) {
                continue;
            }
            let Some(vi) = (0..self.variants[i].len())
                .find(|&k| self.variants[i][k].level == level && same(&self.variants[i][k]))
            else {
                continue;
            };
            let item = &self.model.items[i];
            let v = &self.variants[i][vi];
            let mut c = generate::warm(self.model, item, vi, v, b)?;
            c.warm = true;
            c.pin = self.model.warm_pin;
            c.level = level;
            c.set_lshape(&v.shape);
            Evaluator::new(self.model, self.obs, self.env).eval(&mut c, v, None);
            if !c.feasible {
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
                c.set_lshape(&v.shape);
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
    /// placed, merged into a group label, or has no candidate because a placed label of a
    /// more important item covers its mark (§4.4).
    pub fn in_prefix(&mut self, i: usize) -> bool {
        self.state.placed[i].is_some()
            || self.reasons[i] == Some(Reason::Grouped)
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
/// label are skipped as well, before their leaders are built.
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
    placed: Option<&crate::grid::occupancy::Occupancy>,
) -> (Vec<Cand>, u32) {
    // a line whose label lies along it or nowhere (`placement.line_fallback: none`) takes
    // no label on a leader either
    let models = if item.line_only() {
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
        let internal_rank =
            generate::internal_rank(item, v, models, model.placement.internal_circle_ratio);
        if item.area.is_some() {
            // area anchors: places inside the polygon; beside the dot at the pole only
            // when the label fits nowhere inside (spec §6.5). A pass for leaders alone
            // (the ladder's `distant` and `boundary` steps) makes none of them again.
            let mut inside: Vec<Cand> = Vec::new();
            if let Some(rank) = generate::area_rank(item) {
                generate::area(item, vi, v, rank, model.area_view(), &mut inside);
            }
            if inside.is_empty() {
                generate::adjacent(
                    item,
                    supports,
                    vi,
                    v,
                    model.placement.slider_per_gap,
                    models,
                    stubs.as_ref(),
                    &mut fresh,
                );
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
            generate::line(item, vi, v, model.area_view(), &mut along);
            if along.is_empty() && item.line_only() {
                // no place along the line: no label
            } else if along.is_empty() {
                generate::adjacent(
                    item,
                    supports,
                    vi,
                    v,
                    model.placement.slider_per_gap,
                    models,
                    stubs.as_ref(),
                    &mut fresh,
                );
            } else if models.has(Models::ADJACENT)
                || models.has(Models::SLIDER)
                || models.has(Models::INTERNAL)
            {
                fresh.append(&mut along);
            }
        } else {
            generate::adjacent(
                item,
                supports,
                vi,
                v,
                model.placement.slider_per_gap,
                models,
                stubs.as_ref(),
                &mut fresh,
            );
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
            crate::leaders::distant(model, seeds, item, vi, v, dirs, &keep, &mut fresh);
        }
    }
    if models.has(Models::BOUNDARY) {
        crate::boundary::boundary_candidates(model, obs, item, variants, vis, &keep, &mut fresh);
    }
    for c in &mut fresh {
        c.level = level;
        c.set_lshape(&variants[c.variant as usize].shape);
    }
    (fresh, dropped.get())
}

/// Static evaluation and pruning of an item's fresh candidates (spec §6.7): of the
/// distant candidates the `k_distant` cheapest per variant stay, and feasible candidates
/// costing more than `prune_factor × best + 1` are dropped.
/// The candidates kept, and whether the cost pruning dropped one that is not distant.
fn evaluate_and_prune(
    model: &Model,
    obs: &Obstacles,
    env: &dyn Env,
    variants: &[Variant],
    vis: &[usize],
    mut fresh: Vec<Cand>,
) -> (Vec<Cand>, bool) {
    let mut ev = Evaluator::new(model, obs, env);
    for c in &mut fresh {
        ev.eval(c, &variants[c.variant as usize], None);
    }
    // keep the k_distant cheapest distant candidates per variant
    let kd = model.placement.k_distant;
    let mut keep = vec![true; fresh.len()];
    for &vi in vis {
        let mut ds: Vec<usize> = (0..fresh.len())
            .filter(|&k| fresh[k].variant as usize == vi && fresh[k].kind == Kind::Distant)
            .collect();
        crate::sort::sort_by(&mut ds, |&a, &b| {
            let ka = (!fresh[a].feasible, fresh[a].cost);
            let kb = (!fresh[b].feasible, fresh[b].cost);
            ka.0.cmp(&kb.0)
                .then(crate::math::cmp_f64(ka.1, kb.1))
                .then(a.cmp(&b))
        });
        for &k in ds.iter().skip(kd) {
            keep[k] = false;
        }
    }
    // prune expensive feasible candidates
    let mut pruned = false;
    let best = fresh
        .iter()
        .zip(&keep)
        .filter(|(c, k)| **k && c.feasible)
        .map(|(c, _)| c.cost)
        .fold(f64::INFINITY, f64::min);
    if best.is_finite() {
        let lim = model.placement.prune_factor * best.abs() + 1.0 + best.min(0.0);
        for (k, c) in fresh.iter().enumerate() {
            if c.feasible && c.cost > lim {
                pruned |= keep[k] && c.kind != Kind::Distant;
                keep[k] = false;
            }
        }
    }
    let kept = fresh
        .into_iter()
        .zip(keep)
        .filter_map(|(c, k)| k.then_some(c))
        .collect();
    (kept, pruned)
}

/// The level-0 variant of an item's warm-start box (width and height within 0.5 px) and
/// the box; none for the non-representative members of a group.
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
    let vi = variants
        .iter()
        .position(|v| v.level == 0 && (v.w - b.w()).abs() <= 0.5 && (v.h - b.h()).abs() <= 0.5)?;
    Some((vi, *b))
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
    let vi = variants
        .iter()
        .position(|v| (v.w - b.w()).abs() <= 0.5 && (v.h - b.h()).abs() <= 0.5)?;
    let v = &variants[vi];
    let mut c = generate::warm(model, item, vi, v, *b)?;
    c.warm = true;
    c.pin = model.warm_pin;
    c.level = 0;
    c.set_lshape(&v.shape);
    Evaluator::new(model, obs, env).eval(&mut c, v, None);
    c.feasible.then_some(c)
}
