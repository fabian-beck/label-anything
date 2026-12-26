//! The priority function (spec §9): tiers, scores, coverage, ties and keys.

use crate::env::Env;
use crate::geom::P;
use crate::labels::Variant;
use crate::math::{cmp_f64, maxf, minf};
use crate::model::opts::Ties;
use crate::model::{points_of_single, Item, Model, Prim};
use crate::units::{int, uint};
use serde_json::Value;

/// Resolved priority of one item.
#[derive(Clone, Debug)]
pub struct Prio {
    pub required: bool,
    pub tier: i64,
    pub reserved: bool,
    pub score: f64,
    /// Per-term contributions (`weight × normalized value`).
    pub terms: Vec<(String, f64)>,
    /// Position in the total order (0 = highest).
    pub rank: usize,
    /// Key level: equal-key items share a level; 0 = highest.
    pub key: usize,
    /// NDCG gain `1 / log2(rank + 2)`.
    pub gain: f64,
}

/// Priorities of all items, plus the total order (item indices, highest first).
pub struct Priorities {
    pub prio: Vec<Prio>,
    pub order: Vec<usize>,
    pub n_keys: usize,
    /// The `keep_with` sets, each in total order, and the set of each item.
    pub sets: Vec<Vec<usize>>,
    pub set_of: Vec<Option<usize>>,
}

impl Priorities {
    /// The items that get their labels together or not at all with item `i`: its
    /// `keep_with` set, or `i` alone.
    pub fn unit(&self, i: usize) -> &[usize] {
        match self.set_of[i] {
            Some(si) => &self.sets[si],
            None => std::slice::from_ref(&self.order[self.prio[i].rank]),
        }
    }
}

fn expr_ctx_value(item: &Item) -> la_expr::Value {
    la_expr::Value::from(&item.attrs)
}

fn eval(expr: &la_expr::Expr, item: &Item, attrs: &la_expr::Value) -> la_expr::Value {
    let text = item.label.text();
    let ctx = la_expr::Context {
        attrs,
        id: &item.id,
        index: item.index,
        text: &text,
        priority: item.explicit_priority,
        tier: item.explicit_tier,
        x: item.anchor.x,
        y: item.anchor.y,
    };
    expr.eval(&ctx)
}

/// Raw values of the built-in term `name`, with its settings from `term`.
fn builtin_values(
    name: &str,
    term: &Value,
    model: &Model,
    variants: &[Vec<Variant>],
) -> Vec<Option<f64>> {
    let n = model.items.len();
    match name {
        "input_order" => (0..n).map(|i| Some((n - i) as f64)).collect(),
        "label_size" => (0..n)
            .map(|i| Some(crate::labels::label_size_em2(&model.items[i], &variants[i])))
            .collect(),
        "mark_size" => model.items.iter().map(|it| Some(it.shape.area())).collect(),
        "centrality" => {
            let f = term
                .get("focus")
                .and_then(points_of_single)
                .map(|p| model.to_px.apply(p))
                .unwrap_or_else(|| model.canvas.unwrap_or(model.extent).center());
            model
                .items
                .iter()
                .map(|it| Some(-it.anchor.dist(f)))
                .collect()
        }
        "degree" => model
            .items
            .iter()
            .map(|it| {
                if let Some(d) = it.attrs.get("degree").and_then(attr_number) {
                    return Some(d);
                }
                let mut deg = 0usize;
                for (_, p) in &model.vector {
                    if let Prim::Polyline { points, .. } = p {
                        for e in [points.first(), points.last()].into_iter().flatten() {
                            if it.shape.signed_distance(*e) <= 0.5 {
                                deg += 1;
                            }
                        }
                    }
                }
                Some(deg as f64)
            })
            .collect(),
        "outlierness" => {
            let k = term.get("k").and_then(uint).unwrap_or(5) as usize;
            knn_gaps(model, k.max(1)).into_iter().map(Some).collect()
        }
        _ => vec![None; n],
    }
}

/// Equivalent radius used for shape-to-shape gap distances.
fn eq_radius(it: &Item) -> f64 {
    match &it.shape {
        crate::geom::shape::Shape::Circle { r, .. } => *r,
        s => (s.area() / std::f64::consts::PI).sqrt(),
    }
}

/// k-th nearest-neighbour gap distance of every item among all item marks and the
/// `points`-class discs (spec §4.4 `outlierness`), found exactly in a k-d tree.
fn knn_gaps(model: &Model, k: usize) -> Vec<f64> {
    let mut pts: Vec<(P, f64, Option<usize>)> = model
        .items
        .iter()
        .enumerate()
        .map(|(i, it)| (it.anchor, eq_radius(it), Some(i)))
        .collect();
    for (c, p) in &model.vector {
        if &**c == "points" {
            if let Prim::Disc { c, r } = p {
                pts.push((*c, *r, None));
            }
        }
    }
    let bbox = crate::geom::bbox_of(pts.iter().map(|p| &p.0));
    let tree = KdTree::new(&pts);
    // `k` is the problem's: no room for more neighbours than there are points
    let mut best = Vec::with_capacity(k.min(pts.len()) + 1);
    let mut stack = Vec::new();
    let mut out = Vec::with_capacity(model.items.len());
    for (i, it) in model.items.iter().enumerate() {
        tree.smallest_gaps(&pts, it.anchor, eq_radius(it), i, k, &mut best, &mut stack);
        out.push(if best.len() >= k {
            best[k - 1]
        } else {
            // fewer neighbours than k: the largest gap, or the extent without any
            best.last().copied().unwrap_or(maxf(bbox.w(), bbox.h()))
        });
    }
    out
}

/// A k-d tree over disc centres for [`knn_gaps`]: nodes split at the median of their wider
/// side, leaves of at most 8 discs.
struct KdTree {
    /// Disc indices; the discs of every node are contiguous.
    idx: Vec<u32>,
    nodes: Vec<KdNode>,
}

struct KdNode {
    lo: usize,
    hi: usize,
    /// Bounding box of the centres, and the largest radius.
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    rmax: f64,
    /// Children; 0 for a leaf (the root is no child).
    left: usize,
    right: usize,
}

impl KdTree {
    fn new(pts: &[(P, f64, Option<usize>)]) -> Self {
        let mut t = KdTree {
            idx: (0..pts.len() as u32).collect(),
            nodes: Vec::new(),
        };
        if !pts.is_empty() {
            t.build(pts, 0, pts.len());
        }
        t
    }

    fn build(&mut self, pts: &[(P, f64, Option<usize>)], lo: usize, hi: usize) -> usize {
        let (mut x0, mut y0) = (f64::INFINITY, f64::INFINITY);
        let (mut x1, mut y1, mut rmax) = (f64::NEG_INFINITY, f64::NEG_INFINITY, 0.0);
        for &j in &self.idx[lo..hi] {
            let (c, r, _) = pts[j as usize];
            x0 = minf(x0, c.x);
            y0 = minf(y0, c.y);
            x1 = maxf(x1, c.x);
            y1 = maxf(y1, c.y);
            rmax = maxf(rmax, r);
        }
        let id = self.nodes.len();
        self.nodes.push(KdNode {
            lo,
            hi,
            x0,
            y0,
            x1,
            y1,
            rmax,
            left: 0,
            right: 0,
        });
        if hi - lo > 8 {
            let by_x = x1 - x0 >= y1 - y0;
            crate::sort::sort_by(&mut self.idx[lo..hi], |&a, &b| {
                let (pa, pb) = (pts[a as usize].0, pts[b as usize].0);
                let (ka, kb, sa, sb) = if by_x {
                    (pa.x, pb.x, pa.y, pb.y)
                } else {
                    (pa.y, pb.y, pa.x, pb.x)
                };
                cmp_f64(ka, kb).then(cmp_f64(sa, sb)).then(a.cmp(&b))
            });
            let mid = lo + (hi - lo) / 2;
            let left = self.build(pts, lo, mid);
            let right = self.build(pts, mid, hi);
            self.nodes[id].left = left;
            self.nodes[id].right = right;
        }
        id
    }

    /// A lower bound of the gap from (`a`, `ri`) to every disc of node `n`: rounding is
    /// monotone, so it never exceeds a gap computed as in [`KdTree::smallest_gaps`].
    fn bound(&self, n: usize, a: P, ri: f64) -> f64 {
        let nd = &self.nodes[n];
        let dx = maxf(maxf(nd.x0 - a.x, a.x - nd.x1), 0.0);
        let dy = maxf(maxf(nd.y0 - a.y, a.y - nd.y1), 0.0);
        (dx * dx + dy * dy).sqrt() - nd.rmax - ri
    }

    /// The `k` smallest gaps `max(|c − a| − r − ri, 0)` from (`a`, `ri`) to the discs other
    /// than item `i`, ascending, in `best` (all of them when there are fewer). A node is
    /// skipped only when its bound exceeds the k-th smallest gap found, so the values are
    /// exactly those of a search over every disc.
    #[allow(clippy::too_many_arguments)]
    fn smallest_gaps(
        &self,
        pts: &[(P, f64, Option<usize>)],
        a: P,
        ri: f64,
        i: usize,
        k: usize,
        best: &mut Vec<f64>,
        stack: &mut Vec<usize>,
    ) {
        best.clear();
        stack.clear();
        if !self.nodes.is_empty() {
            stack.push(0);
        }
        while let Some(n) = stack.pop() {
            if best.len() >= k && self.bound(n, a, ri) > best[k - 1] {
                continue;
            }
            let nd = &self.nodes[n];
            if nd.left == 0 {
                for &j in &self.idx[nd.lo..nd.hi] {
                    let (c, r, idx) = pts[j as usize];
                    if idx == Some(i) {
                        continue;
                    }
                    let g = maxf(c.dist(a) - r - ri, 0.0);
                    if best.len() < k || g < best[k - 1] {
                        let at = best.partition_point(|&x| x <= g);
                        best.insert(at, g);
                        best.truncate(k);
                    }
                }
            } else {
                // the nearer child is visited first (pushed last)
                let (l, r) = (nd.left, nd.right);
                if self.bound(l, a, ri) <= self.bound(r, a, ri) {
                    stack.push(r);
                    stack.push(l);
                } else {
                    stack.push(l);
                    stack.push(r);
                }
            }
        }
    }
}

fn attr_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

/// Normalize values across items (spec §9.1). Missing values become 0.
pub fn normalize(vals: &[Option<f64>], how: &str) -> Vec<f64> {
    let present: Vec<(usize, f64)> = vals
        .iter()
        .enumerate()
        .filter_map(|(i, v)| v.map(|x| (i, x)))
        .collect();
    let mut out = vec![0.0; vals.len()];
    match how {
        "none" => {
            for (i, v) in present {
                out[i] = v;
            }
        }
        "minmax" => {
            let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
            for &(_, v) in &present {
                lo = lo.min(v);
                hi = hi.max(v);
            }
            if hi > lo {
                for (i, v) in present {
                    out[i] = (v - lo) / (hi - lo);
                }
            }
        }
        _ => {
            let n = present.len();
            let mut sorted = present.clone();
            crate::sort::sort_by(&mut sorted, |a, b| cmp_f64(a.1, b.1).then(a.0.cmp(&b.0)));
            let mut k = 0;
            while k < n {
                let mut e = k;
                while e + 1 < n && sorted[e + 1].1 == sorted[k].1 {
                    e += 1;
                }
                let avg = (k + e) as f64 * 0.5;
                let norm = if n > 1 { avg / (n - 1) as f64 } else { 1.0 };
                for s in &sorted[k..=e] {
                    out[s.0] = norm;
                }
                k = e + 1;
            }
        }
    }
    out
}

/// The priorities of the items of `model`, built from `problem`.
pub fn compute(
    model: &Model,
    problem: &Value,
    variants: &[Vec<Variant>],
    env: &dyn Env,
) -> Priorities {
    let n = model.items.len();
    let pv = &model.priority_value;
    let attrs: Vec<la_expr::Value> = model.items.iter().map(expr_ctx_value).collect();
    // tiers
    let tier_rules: Vec<(la_expr::Expr, i64)> = pv
        .get("tiers")
        .and_then(|t| t.as_array())
        .into_iter()
        .flatten()
        .filter_map(|r| {
            Some((
                la_expr::parse(r.get("where")?.as_str()?).ok()?,
                int(r.get("tier")?)?,
            ))
        })
        .collect();
    let mut tiers: Vec<i64> = model
        .items
        .iter()
        .enumerate()
        .map(|(i, it)| {
            it.explicit_tier.unwrap_or_else(|| {
                tier_rules
                    .iter()
                    .find(|(e, _)| la_expr::truthy(&eval(e, it, &attrs[i])))
                    .map(|r| r.1)
                    .unwrap_or(0)
            })
        })
        .collect();
    // scores
    let mut scores = vec![0.0; n];
    let mut contribs: Vec<Vec<(String, f64)>> = vec![Vec::new(); n];
    let items = &problem["items"];
    let hosted: Vec<_> = (model.items.iter())
        .map(|it| env.priority(&items[it.input], it.index))
        .collect();
    if hosted.iter().any(Option::is_some) {
        for (i, (it, hosted)) in model.items.iter().zip(hosted).enumerate() {
            let Some((t, s)) = hosted else { continue };
            assert!(s.is_finite(), "Env::priority: {s} for item {:?}", it.id);
            scores[i] = s;
            if let (Some(t), None) = (t, it.explicit_tier) {
                tiers[i] = t;
            }
        }
    } else if let Some(terms) = pv.get("terms").and_then(|t| t.as_array()) {
        for term in terms {
            let weight = term.get("weight").and_then(|w| w.as_f64()).unwrap_or(1.0);
            let how = term
                .get("normalize")
                .and_then(|w| w.as_str())
                .unwrap_or("rank");
            let (name, raw): (String, Vec<Option<f64>>) =
                if let Some(b) = term.get("builtin").and_then(|b| b.as_str()) {
                    (b.to_string(), builtin_values(b, term, model, variants))
                } else if let Some(a) = term.get("attr").and_then(|a| a.as_str()) {
                    (
                        a.to_string(),
                        model
                            .items
                            .iter()
                            .map(|it| it.attrs.get(a).and_then(attr_number))
                            .collect(),
                    )
                } else if let Some(src) = term.get("expr").and_then(|e| e.as_str()) {
                    let vals = match la_expr::parse(src) {
                        Ok(e) => model
                            .items
                            .iter()
                            .enumerate()
                            .map(|(i, it)| la_expr::term_number(&eval(&e, it, &attrs[i])))
                            .collect(),
                        Err(_) => vec![None; n],
                    };
                    (src.to_string(), vals)
                } else {
                    continue;
                };
            let finite: Vec<Option<f64>> = raw
                .into_iter()
                .map(|v| v.filter(|x| x.is_finite()))
                .collect();
            let norm = normalize(&finite, how);
            for i in 0..n {
                let c = weight * norm[i];
                scores[i] += c;
                contribs[i].push((name.clone(), c));
            }
        }
    }
    for (i, it) in model.items.iter().enumerate() {
        if let Some(p) = it.explicit_priority {
            scores[i] = p;
        }
    }
    let cmp_items = |a: usize, b: usize, reserved: &[bool]| -> std::cmp::Ordering {
        let ia = &model.items[a];
        let ib = &model.items[b];
        ib.required
            .cmp(&ia.required)
            .then(tiers[b].cmp(&tiers[a]))
            .then(reserved[b].cmp(&reserved[a]))
            .then(cmp_f64(scores[b], scores[a]))
            .then_with(|| match model.ties {
                Ties::InputOrder => a.cmp(&b),
                Ties::Id => ia.id.cmp(&ib.id).then(a.cmp(&b)),
                Ties::AnchorX => cmp_f64(ia.anchor.x, ib.anchor.x).then(a.cmp(&b)),
            })
    };
    // coverage reservation
    let mut reserved = vec![false; n];
    if let Some(cov) = pv.get("coverage").filter(|c| c.is_object()) {
        if let Some(e) = cov
            .get("by")
            .and_then(|b| b.as_str())
            .and_then(|s| la_expr::parse(s).ok())
        {
            let m = cov.get("min_per_group").and_then(uint).unwrap_or(1) as usize;
            let mut order: Vec<usize> = (0..n).collect();
            let none = vec![false; n];
            crate::sort::sort_by(&mut order, |&a, &b| cmp_items(a, b, &none));
            let mut groups: Vec<(la_expr::Value, usize)> = Vec::new();
            for &i in &order {
                let v = eval(&e, &model.items[i], &attrs[i]);
                match groups.iter_mut().find(|g| la_expr::values_equal(&g.0, &v)) {
                    Some(g) => {
                        if g.1 < m {
                            g.1 += 1;
                            reserved[i] = true;
                        }
                    }
                    None => {
                        groups.push((v, 1));
                        reserved[i] = m >= 1;
                    }
                }
            }
        }
    }
    // total order
    let mut order: Vec<usize> = (0..n).collect();
    crate::sort::sort_by(&mut order, |&a, &b| cmp_items(a, b, &reserved));
    // key levels, by the place in this order
    let mut prio: Vec<Prio> = (0..n)
        .map(|i| Prio {
            required: model.items[i].required,
            tier: tiers[i],
            reserved: reserved[i],
            score: scores[i],
            terms: std::mem::take(&mut contribs[i]),
            rank: 0,
            key: 0,
            gain: 0.0,
        })
        .collect();
    let mut level = 0usize;
    let mut keys = vec![0; n];
    let mut place = vec![0; n];
    for (r, &i) in order.iter().enumerate() {
        if r > 0 {
            let p = order[r - 1];
            let same_key = prio[p].required == prio[i].required
                && prio[p].tier == prio[i].tier
                && prio[p].reserved == prio[i].reserved
                && scores[p] == scores[i];
            if !same_key {
                level += 1;
            }
        }
        keys[r] = level;
        place[i] = r;
    }
    // a group's label goes to the place of its first member, a `keep_with` set to that of its
    // first label
    let first = |members: &[usize], place: &[usize]| members.iter().map(|&i| place[i]).min();
    for (rep, members) in &model.groups {
        place[*rep] = first(members, &place).unwrap_or(place[*rep]);
    }
    let mut sets = keep_with_sets(model);
    let mut set_of = vec![None; n];
    for (si, set) in sets.iter().enumerate() {
        let r = first(set, &place).unwrap_or(0);
        for &i in set {
            place[i] = r;
            set_of[i] = Some(si);
        }
    }
    crate::sort::sort_by_key(&mut order, |&i| place[i]);
    for (r, &i) in order.iter().enumerate() {
        prio[i].rank = r;
        prio[i].key = keys[place[i]];
        prio[i].gain = std::f64::consts::LN_2 / crate::math::ln(r as f64 + 2.0);
    }
    for set in &mut sets {
        crate::sort::sort_by_key(set, |&i| prio[i].rank);
    }
    Priorities {
        prio,
        order,
        n_keys: level + 1,
        sets,
        set_of,
    }
}

/// The font class of each item (`priority.font_classes`, spec §9.4): each class takes the
/// items of the total order up to its end (cumulative) that no earlier class took; a group
/// label goes by its best-ranked member. `None`: no class (the item keeps its size).
pub fn font_classes(model: &Model, pri: &Priorities) -> Vec<Option<usize>> {
    use crate::model::ClassEnd;
    let n = model.items.len();
    let mut ends = Vec::with_capacity(model.font_classes.len());
    let mut last = 0usize;
    for c in &model.font_classes {
        let end = match c.first {
            None => n,
            Some(ClassEnd::Count(k)) => k.min(n),
            Some(ClassEnd::Share(f)) => (maxf((f * n as f64 - 1e-9).ceil(), 0.0) as usize).min(n),
        };
        last = last.max(end);
        ends.push(last);
    }
    let class_of = |r: usize| ends.iter().position(|&e| r < e);
    let mut out: Vec<Option<usize>> = pri.prio.iter().map(|p| class_of(p.rank)).collect();
    for (rep, members) in &model.groups {
        let best = members
            .iter()
            .map(|&i| pri.prio[i].rank)
            .min()
            .unwrap_or(pri.prio[*rep].rank);
        out[*rep] = class_of(best);
    }
    out
}

/// All-or-none sets (each with ≥ 2 members), members in input order; the representative of a
/// group stands for its members.
fn keep_with_sets(model: &Model) -> Vec<Vec<usize>> {
    if model.items.iter().all(|it| it.keep_with.is_none()) {
        return Vec::new();
    }
    joined_items(model)
}

/// The sets of a problem that has some (much code: only a browser that needs it compiles it).
#[inline(never)]
fn joined_items(model: &Model) -> Vec<Vec<usize>> {
    use crate::model::KeepWith;
    let n = model.items.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], x: usize) -> usize {
        let mut r = x;
        while p[r] != r {
            r = p[r];
        }
        let mut y = x;
        while p[y] != r {
            let nx = p[y];
            p[y] = r;
            y = nx;
        }
        r
    }
    let labeled = |i: usize| model.group_rep(i).unwrap_or(i);
    let mut by_name: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    let mut ids: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    for it in &model.items {
        ids.insert(&it.id, labeled(it.index));
    }
    let mut involved = vec![false; n];
    for it in &model.items {
        let i = labeled(it.index);
        match &it.keep_with {
            Some(KeepWith::Set(name)) => {
                involved[i] = true;
                if let Some(&first) = by_name.get(name.as_str()) {
                    let (a, b) = (find(&mut parent, first), find(&mut parent, i));
                    parent[a.max(b)] = a.min(b);
                } else {
                    by_name.insert(name, i);
                }
            }
            Some(KeepWith::Ids(list)) => {
                for id in list {
                    if let Some(&j) = ids.get(id.as_str()) {
                        involved[i] = true;
                        involved[j] = true;
                        let (a, b) = (find(&mut parent, j), find(&mut parent, i));
                        parent[a.max(b)] = a.min(b);
                    }
                }
            }
            None => {}
        }
    }
    let mut sets: std::collections::BTreeMap<usize, Vec<usize>> = std::collections::BTreeMap::new();
    for (i, &inv) in involved.iter().enumerate().take(n) {
        if inv {
            let r = find(&mut parent, i);
            sets.entry(r).or_default().push(i);
        }
    }
    sets.into_values().filter(|s| s.len() >= 2).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use la_expr::det_math::Pcg32;

    #[test]
    fn kd_tree_finds_the_exact_kth_gap() {
        // heavy-tailed centres (a dense core, far outliers) with mixed radii
        let mut rng = Pcg32::new(7);
        let mut u = || rng.next_f64() + 1e-9;
        let pts: Vec<(P, f64, Option<usize>)> = (0..600)
            .map(|i| {
                let (a, b) = (u(), u());
                let spread = 1.0 / (a * a) - 1.0;
                let c = P::new(400.0 + spread * (b - 0.5), 300.0 + spread * (u() - 0.5));
                (
                    c,
                    [0.0, 1.5, 6.0][i % 3],
                    if i % 4 == 0 { None } else { Some(i) },
                )
            })
            .collect();
        let tree = KdTree::new(&pts);
        let (mut best, mut stack) = (Vec::new(), Vec::new());
        for k in [1, 5] {
            for (q, &(a, ri, idx)) in pts.iter().enumerate() {
                let Some(i) = idx else { continue };
                let mut all: Vec<f64> = pts
                    .iter()
                    .enumerate()
                    .filter(|&(j, _)| j != q)
                    .map(|(_, &(c, r, _))| maxf(c.dist(a) - r - ri, 0.0))
                    .collect();
                crate::sort::sort_by(&mut all, |x, y| cmp_f64(*x, *y));
                tree.smallest_gaps(&pts, a, ri, i, k, &mut best, &mut stack);
                assert_eq!(best.as_slice(), &all[..k]);
            }
        }
    }

    #[test]
    fn rank_normalization_with_ties_and_missing() {
        let v = normalize(&[Some(3.0), Some(1.0), None, Some(3.0), Some(2.0)], "rank");
        assert_eq!(
            v,
            vec![(2.0 + 3.0) / 2.0 / 3.0, 0.0, 0.0, 2.5 / 3.0, 1.0 / 3.0]
        );
        let m = normalize(&[Some(2.0), Some(4.0), None], "minmax");
        assert_eq!(m, vec![0.0, 1.0, 0.0]);
    }
}
