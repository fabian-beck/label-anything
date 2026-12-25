//! Label Anything core: the label placement engine.
//!
//! One problem description goes in (`spec/schema/problem.v1.json`), one list of placed
//! labels and leaders comes out (`spec/schema/result.v1.json`). See `spec/spec.md` for
//! the normative semantics. This crate has no I/O; backgrounds, files, the clock and
//! host callbacks are injected through [`env::Env`].

#![forbid(unsafe_code)]

pub mod boundary;
pub mod candidates;
pub mod cost;
pub mod env;
pub mod fonts;
pub mod generate;
pub mod generated;
pub mod geom;
pub mod grid;
pub mod index;
pub mod labels;
pub mod leaders;
pub mod math;
pub mod model;
pub mod obstacles;
pub mod options;
pub mod par;
pub mod priority;
pub mod result;
pub mod solver;
pub mod sort;
pub mod units;
pub mod validate;

use env::Env;
use serde_json::Value;
use validate::Issue;

/// Version of this implementation.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// A failed solve: validation errors or a problem that cannot be prepared.
#[derive(Clone, Debug)]
pub struct PlaceError {
    pub errors: Vec<Issue>,
}

/// One line per error (`pointer code: message`), without a trailing newline.
impl std::fmt::Display for PlaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (k, e) in self.errors.iter().enumerate() {
            if k > 0 {
                writeln!(f)?;
            }
            write!(
                f,
                "{} {}: {}",
                if e.pointer.is_empty() {
                    "/"
                } else {
                    &e.pointer
                },
                e.code,
                e.message
            )?;
        }
        Ok(())
    }
}

impl std::error::Error for PlaceError {}

impl From<model::BuildError> for PlaceError {
    fn from(e: model::BuildError) -> PlaceError {
        PlaceError {
            errors: vec![Issue::new(e.pointer, &e.code, e.message)],
        }
    }
}

/// Grid data for debug rendering (only built when `output.debug_svg` is set).
pub struct DebugData {
    pub grid: grid::GridSpec,
    /// (class name, coverage 0..255 per cell)
    pub classes: Vec<(String, Vec<u8>)>,
    /// (item id, label box, feasible) of all candidates (a turned label: its box before
    /// it is turned)
    pub candidates: Vec<(String, geom::Rect, bool)>,
    /// The rotation of each candidate (degrees, clockwise on screen; 0: not turned).
    pub rotations: Vec<f64>,
}

/// Solve a problem. Validation errors are returned as `Err`.
pub fn place(problem: &Value, env: &dyn Env) -> Result<Value, PlaceError> {
    let report = validate::validate(problem);
    if !report.valid {
        return Err(PlaceError {
            errors: report.errors,
        });
    }
    place_validated(problem, env, report.warnings).map(|(r, _)| r)
}

/// Solve a problem that already passed `validate` (its warnings are passed through) and,
/// when `output.debug_svg` is set, return the model and grid data for rendering.
pub fn place_validated(
    problem: &Value,
    env: &dyn Env,
    warnings: Vec<Issue>,
) -> Result<(Value, Option<(model::Model, DebugData)>), PlaceError> {
    let t0 = env.now_ms();
    let mut m = model::build(problem, env)?;
    m.warnings.extend(warnings);
    let owned_fonts = labels::user_fonts(&mut m, env).map_err(|(p, msg)| PlaceError {
        errors: vec![Issue::new(p, "invalid_value", msg)],
    })?;
    let fonts: &la_text::FontBook = match &owned_fonts {
        Some(b) => b,
        None => crate::fonts::bundled_fonts(),
    };
    let measurer = labels::Measurer {
        fonts,
        env,
        shaping: &m.shaping,
    };
    let mut font_warnings = labels::unknown_fonts(&measurer, &m.items);
    font_warnings.extend(labels::missing_glyphs(&measurer, &m.items));
    let mut variants: Vec<Vec<labels::Variant>> = m
        .items
        .iter()
        .map(|it| labels::base_variants(&measurer, it))
        .collect();
    let pri = priority::compute(&m, &variants, env);
    // font classes (spec §9.4): the priorities stay those of the nominal sizes
    m.font_class = priority::font_classes(&m, &pri);
    m.warnings.extend(font_warnings);
    m.key_level = pri.prio.iter().map(|p| p.key).collect();
    for ((item, class), v) in m.items.iter_mut().zip(&m.font_class).zip(&mut variants) {
        if let Some(c) = class.map(|k| m.font_classes[k]) {
            if c.scale != 1.0 || c.weight.is_some() {
                item.rescale(c.scale, c.weight);
                *v = labels::base_variants(&measurer, item);
            }
        }
    }
    let mut min_font = f64::INFINITY;
    for it in &m.items {
        min_font = min_font.min(it.font.size);
        if let model::LabelSpec::Composite { parts, .. } = &it.label {
            for p in parts {
                if let model::PartSpec::Text(t) = p {
                    min_font = min_font.min(t.font.size);
                }
            }
        }
    }
    if !min_font.is_finite() {
        min_font = m.default_em;
    }
    // the grids cover the working extent: it must be finite and not too finely divided
    let (ew, eh) = (m.extent.w(), m.extent.h());
    if !(ew.is_finite() && eh.is_finite()) {
        return Err(PlaceError {
            errors: vec![Issue::new(
                "",
                "limit",
                format!("the working extent ({ew} × {eh} px) is not finite"),
            )],
        });
    }
    let cells = obstacles::grid_cells(&m, obstacles::grid_cell(&m, min_font));
    if cells > obstacles::MAX_GRID_CELLS {
        return Err(PlaceError {
            errors: vec![Issue::new(
                "/solver/grid_cell",
                "limit",
                format!(
                    "the grid would have {cells} cells (at most {}): use a larger solver.grid_cell",
                    obstacles::MAX_GRID_CELLS
                ),
            )],
        });
    }
    let mut obs = obstacles::prepare(&m, min_font);
    obs.set_points_rule(&m, &variants, generate::slider_boxes);
    obs.set_lower_rule(&m, &variants);
    let t1 = env.now_ms();
    let mut s = solver::Solve::new(&m, &obs, env, &pri, measurer, variants);
    s.generate_level0();
    let t2 = env.now_ms();
    env.progress("greedy", 0.0);
    solver::greedy::run(&mut s);
    s.first.clone_from(&s.state.placed);
    let t3 = env.now_ms();
    use model::opts::Effort;
    // pinned labels (spec §10.1): the solve only adds labels around them, in the greedy pass
    // and the priority repair; what lies between would move labels
    let pinned = s.pinned.iter().any(|&p| p);
    let steps = (m.solver.time_budget_ms * solver::local::STEPS_PER_MS) as u64;
    let search = !pinned && m.solver.effort != Effort::Low && m.items.len() > 1 && steps > 0;
    let deadline = if t0 > 0.0 || env.now_ms() > 0.0 {
        env.now_ms() + 10.0 * m.solver.guard_ms()
    } else {
        0.0
    };
    if search && m.warm.is_empty() {
        // (first: the search would look for room where only a column has some; after a warm
        // start it can mend a column that a new one would move as a whole)
        solver::fan::fan_pass(&mut s);
    }
    let mut local = solver::local::Search::new(&s, steps);
    // twice when what follows the search changes something: that can give it new openings
    let mut built = None;
    for _ in 0..2 {
        if search {
            local.run(&mut s, deadline);
        }
        let searched = s.state.placed.clone();
        // (the columns not again on the labels they left)
        if !pinned && built.as_ref() != Some(&searched) {
            solver::fan::fan_pass(&mut s);
            solver::repair::boundary_pass(&mut s);
            solver::repair::boundary_fill(&mut s);
            built = Some(s.state.placed.clone());
        }
        solver::repair::priority_repair(&mut s, (!search).then_some(deadline));
        if !search || s.state.placed == searched {
            break;
        }
        local.follow(&s, &searched);
    }
    s.iterations = local.steps;
    if search {
        solver::align::align_pass(&mut s);
        solver::repair::priority_repair(&mut s, Some(deadline));
    }
    let strategy = if search { "local" } else { "greedy" };
    let t4 = env.now_ms();
    let ver = solver::verify::verify(&mut s);
    let t5 = env.now_ms();
    let phases = [
        ("prepare", t1 - t0),
        ("candidates", t2 - t1),
        ("greedy", t3 - t2),
        ("local", t4 - t3),
        ("verify", t5 - t4),
    ];
    let mut res = result::build(&mut s, &ver, &phases, env.now_ms() - t0, strategy);
    let debug = if m.output.debug_svg {
        Some(DebugData {
            grid: obs.grid,
            classes: obs
                .classes
                .iter()
                .filter_map(|c| {
                    c.sat.as_ref().map(|sat| {
                        (
                            c.name.clone(),
                            (0..obs.grid.cells())
                                .map(|i| sat.cell(i % obs.grid.cols, i / obs.grid.cols))
                                .collect(),
                        )
                    })
                })
                .collect(),
            candidates: s
                .cands
                .iter()
                .map(|c| (m.items[c.item as usize].id.clone(), c.upright(), c.feasible))
                .collect(),
            rotations: s.cands.iter().map(|c| c.angle()).collect(),
        })
    } else {
        None
    };
    if let Some(st) = res.get_mut("stats") {
        st["runtime_ms"] = Value::from(env.now_ms() - t0);
    }
    Ok((res, debug.map(|d| (m, d))))
}

/// The examples of the README are tested with the documentation.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
