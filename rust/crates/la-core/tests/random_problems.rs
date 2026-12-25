//! Property test: random problems (several priority bands, obstacles, leaders, composite
//! labels, groups, `keep_with` sets, label budgets) must always solve with 0 hard violations,
//! 0 priority inversions and 0 leader crossings, with each set labeled as a whole or not at
//! all, deterministically. The solver's own verification would *repair* a violation (and
//! report it), so any non-zero count here is a solver bug.
use label_anything_core::env::BasicEnv;
use label_anything_core::place;
use serde_json::{json, Value};

/// Small deterministic generator (SplitMix64).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.f()
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

const WORDS: [&str; 12] = [
    "Alpha",
    "Beta",
    "Gamma",
    "Delta",
    "Epsilon",
    "Zeta",
    "Eta",
    "Theta",
    "Iota",
    "Kappa",
    "org.example.Name",
    "A much longer label",
];

/// `leaders.max_length` (px) of the problems that set it.
const MAX_LENGTH: f64 = 40.0;

/// The random problem of `seed` and the items of its `keep_with` sets.
fn problem(seed: u64) -> (Value, Vec<Vec<usize>>) {
    let mut r = Rng(seed);
    let (w, h) = (r.range(200.0, 500.0), r.range(150.0, 400.0));
    let n = 5 + r.below(40) as usize;
    let clustered = r.below(2) == 0;
    let (cx, cy) = (w * 0.5, h * 0.5);
    let mut items = Vec::new();
    for i in 0..n {
        let (x, y) = if clustered {
            (cx + r.range(-60.0, 60.0), cy + r.range(-45.0, 45.0))
        } else {
            (r.range(0.0, w), r.range(0.0, h))
        };
        let text = WORDS[r.below(WORDS.len() as u64) as usize];
        let label = match r.below(6) {
            0 => json!({"type": "composite", "gap": 2, "parts": [
                {"type": "icon", "width": 9, "height": 9, "shape": "circle"},
                {"type": "text", "text": text}]}),
            1 => json!({"type": "text", "text": text, "wrap": {"max_width": 40, "max_lines": 2}}),
            2 => json!({"type": "box", "width": r.range(8.0, 40.0), "height": r.range(6.0, 20.0)}),
            _ => json!({"type": "text", "text": text}),
        };
        let mut item = json!({
            "id": format!("i{i}"),
            "anchor": {"type": "point", "x": x, "y": y},
            "label": label,
            // few distinct scores: several items per priority band
            "priority": r.below(4) as f64,
        });
        if r.below(10) == 0 {
            item["required"] = json!(true);
        }
        if r.below(12) == 0 {
            item["tier"] = json!(1);
        }
        items.push(item);
    }
    let mut obstacles = json!({"vector": [
        {"class": "points", "points": (0..r.below(200)).map(|_| json!([r.range(0.0, w), r.range(0.0, h)])).collect::<Vec<_>>(), "r": 1.5},
        {"class": "walls", "rects": (0..r.below(4)).map(|_| json!([r.range(0.0, w), r.range(0.0, h), r.range(5.0, 60.0), r.range(5.0, 60.0)])).collect::<Vec<_>>()}
    ]});
    if r.below(3) == 0 {
        obstacles["vector"]
            .as_array_mut()
            .unwrap()
            .push(json!({"class": "lines",
            "polylines": [[[0.0, r.range(0.0, h)], [w, r.range(0.0, h)]]], "width": 1.5}));
    }
    let models = match r.below(4) {
        0 => json!(["adjacent", "slider"]),
        1 => json!(["adjacent", "slider", "distant"]),
        2 => json!(["adjacent", "slider", "boundary"]),
        _ => json!(["adjacent", "slider", "distant", "boundary"]),
    };
    let style = ["straight", "angles", "orthogonal", "elbow", "curved"][r.below(5) as usize];
    let omission = ["strict", "strict", "prefix", "strict"][r.below(4) as usize];
    let effort = ["low", "medium", "high"][r.below(3) as usize];
    // drawn last, so that the problems are otherwise those of the seeds before
    let stubs = ["off", "auto"][(r.below(3) == 0) as usize];
    let mut avoid = json!({"walls": "hard", "points": 0.3, "lines": 1.0});
    if r.below(2) == 0 {
        // labels may cover the marks of less important items (spec §4.4)
        avoid["lower_items"] = json!(2.0);
    }
    let mut sets = Vec::new();
    for first in (0..n - 2).step_by(6) {
        if r.below(3) == 0 {
            let set: Vec<usize> = (first..first + 2 + r.below(2) as usize).collect();
            // by name, or by the ids of the other members
            if r.below(2) == 0 {
                for &i in &set {
                    items[i]["keep_with"] = json!(format!("set{first}"));
                }
            } else {
                let ids: Vec<String> = set[1..].iter().map(|i| format!("i{i}")).collect();
                items[first]["keep_with"] = json!(ids);
            }
            sets.push(set);
        }
        if first + 4 < n && r.below(6) == 0 {
            for item in &mut items[first + 3..first + 5] {
                item["group"] = json!(format!("group{first}"));
            }
        }
    }
    let mut priority = json!({"omission": omission});
    if r.below(4) == 0 {
        priority["budget"] = json!({"max_labels": 3 + r.below(n as u64)});
    }
    let mut leaders = json!({"style": style});
    if r.below(4) == 0 {
        // the limit holds from the mark's center, too
        leaders["attach"] = json!("center");
        leaders["max_length"] = json!(MAX_LENGTH);
    }
    let p = json!({
        "canvas": {"width": w, "height": h, "padding": 2},
        "items": items,
        "obstacles": obstacles,
        "avoid": {"label": avoid},
        "placement": {"models": models, "stubs": stubs},
        "leaders": leaders,
        "priority": priority,
        "solver": {"effort": effort, "time_budget_ms": 0.3}
    });
    (p, sets)
}

/// Whether the leader of placement `p` is longer than a problem that limits it allows (it
/// does not limit those of a column and of a group).
fn too_long(p: &Value) -> bool {
    let points: Vec<[f64; 2]> =
        serde_json::from_value(p["leader"]["points"].clone()).unwrap_or_default();
    let length = |s: &[[f64; 2]]| (s[1][0] - s[0][0]).hypot(s[1][1] - s[0][1]);
    p["model"] != "boundary"
        && p["members"].is_null()
        && points.windows(2).map(length).sum::<f64>() > MAX_LENGTH + 1e-6
}

/// Whether the label of placement `b` stands where that of `a` does, with the same leader.
fn stays(a: &Value, b: &Value) -> bool {
    let near = |x: &Value, y: &Value| (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() < 1e-6;
    let ends = |p: &Value| {
        p["leader"]["points"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    };
    let (l, m) = (ends(a), ends(b));
    b["placed"] == true
        && ["x", "y", "w", "h"]
            .iter()
            .all(|k| near(&a["box"][k], &b["box"][k]))
        && l.len() == m.len()
        && (l.iter().zip(&m)).all(|(p, q)| near(&p[0], &q[0]) && near(&p[1], &q[1]))
}

#[test]
fn random_problems_keep_the_guarantees() {
    let n: u64 = std::env::var("LA_RANDOM_CASES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(150);
    let mut failures = Vec::new();
    for seed in 0..n {
        let (p, sets) = problem(seed);
        let r = place(&p, &BasicEnv).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        let st = &r["stats"];
        for k in ["hard_violations", "priority_inversions", "leader_crossings"] {
            if st[k] != 0 {
                failures.push(format!("seed {seed}: {k} = {}", st[k]));
            }
        }
        if p["leaders"]["max_length"].is_number() {
            for l in r["placements"].as_array().unwrap() {
                if too_long(l) {
                    failures.push(format!("seed {seed}: a leader is too long: {l}"));
                }
            }
        }
        for set in sets {
            let placed = |&i: &usize| r["placements"][i]["placed"] == true;
            if set.iter().any(placed) != set.iter().all(placed) {
                failures.push(format!("seed {seed}: the set {set:?} is split"));
            }
        }
        let r2 = place(&p, &BasicEnv).unwrap();
        if r["placements"] != r2["placements"] {
            failures.push(format!("seed {seed}: not deterministic"));
        }
        // with its own result pinned, every label stays where it is (spec §10.1)
        let mut again = p.clone();
        again["warm_start"] = json!({"pin": true, "placements": r["placements"]});
        let r3 = place(&again, &BasicEnv).unwrap();
        let both = r["placements"].as_array().unwrap().iter();
        for (a, b) in both.zip(r3["placements"].as_array().unwrap()) {
            if a["placed"] == true && !stays(a, b) {
                failures.push(format!("seed {seed}: pinned {a} is now {b}"));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
