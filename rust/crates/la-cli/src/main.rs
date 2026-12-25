//! `label-anything` command-line interface.
//!
//! ```text
//! label-anything place problem.json -o result.json [--debug-svg out.svg] [--time 200]
//! label-anything place --anchors pts.csv --labels-col name --priority-col traffic --omission prefix \
//!                      --background bg.png --preset map -o out.json
//! label-anything render problem.json result.json -o overlay.svg
//! label-anything validate problem.json
//! label-anything bench [--suite full|quick] [--references] [--perf] [--previous old.json] -o bench-report/ [-- ARGS]
//! label-anything serve --port 7077
//! ```
//! `-` reads stdin / writes stdout. Exit codes: 0 success, 1 invalid problem or input, 2
//! any other error.

mod csv;
mod serve;

#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Freed memory stays with the process: solves that follow each other (`--warmup`,
/// `bench`, `serve`) reuse it instead of mimalloc returning (purging) it to the system and
/// the next solve faulting it in again, which with transparent huge pages cost tens of
/// milliseconds now and then. `MIMALLOC_PURGE_DELAY` still overrides this.
#[cfg(feature = "mimalloc")]
fn keep_freed_memory() {
    extern "C" {
        fn mi_option_set(option: std::os::raw::c_int, value: std::os::raw::c_long);
    }
    // `mi_option_purge_delay` of the bundled mimalloc (v3, libmimalloc-sys 0.1.49)
    const MI_OPTION_PURGE_DELAY: std::os::raw::c_int = 15;
    if std::env::var_os("MIMALLOC_PURGE_DELAY").is_none() {
        // SAFETY: sets a mimalloc option; any value is valid, -1 never purges
        unsafe { mi_option_set(MI_OPTION_PURGE_DELAY, -1) }
    }
}

use clap::{Parser, Subcommand};
use label_anything::{Issue, NativeEnv, Report};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    name = "label-anything",
    version,
    about = "Label placement engine: place labels and leaders avoiding obstacles, with priority-driven omission.",
    after_help = "Files: `-` reads stdin / writes stdout.\n\
                  Exit codes: 0 success, 1 invalid problem or input (errors on stderr), 2 any other error."
)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
#[allow(clippy::large_enum_variant)] // parsed once per process
enum Cmd {
    /// Solve a problem (JSON) or build one from a CSV of anchors.
    ///
    /// Validation errors and warnings go to stderr. The problem options below set the
    /// field named in parentheses, in a JSON problem as well as in a CSV one.
    Place(PlaceArgs),
    /// Render the debug overlay of a problem and a result.
    ///
    /// The problem is validated, and the result must be one of this problem (one placement
    /// per item, in order). Without heatmaps and candidates (those exist only during the
    /// solve: `place --debug-svg`).
    Render(RenderArgs),
    /// Validate a problem; exit code 1 when it is invalid.
    ///
    /// Errors and warnings go to stderr, the report with --json to stdout. The files that the
    /// problem names (backgrounds, fonts) are not read.
    Validate(ValidateArgs),
    /// For developers of the engine: run its regression suite, in a clone of the repository.
    ///
    /// Runs bench/run.py with this binary as the `rust` solver. Python: $LA_BENCH_PYTHON, else
    /// bench/.venv's interpreter when present, else python3. Arguments after `--` are passed
    /// to bench/run.py unchanged.
    Bench(BenchArgs),
    /// HTTP server: POST /place and POST /validate with a JSON body, GET /health.
    ///
    /// Problems may read files only with --allow-files, and never when the request comes from
    /// a web page (it has an Origin header). Relative paths resolve against the working
    /// directory. Ctrl-C or SIGTERM ends the server once the requests in progress are answered.
    Serve(ServeArgs),
}

/// The arguments of `place`.
#[derive(clap::Args)]
struct PlaceArgs {
    /// Problem JSON file, or `-` for stdin. Omit when using --anchors.
    problem: Option<String>,
    /// Output result file (`-` = stdout, the default).
    #[arg(short, long, default_value = "-")]
    output: PathBuf,
    /// Also write the debug SVG overlay (with heatmaps and candidates); `-` = stdout, with
    /// the result in a file.
    #[arg(long)]
    debug_svg: Option<PathBuf>,
    /// Pretty-print the result.
    #[arg(long)]
    pretty: bool,
    /// Solve without the wall-clock guards: the same result on any machine, however busy
    /// it is.
    #[arg(long)]
    no_clock: bool,
    /// For benchmarks: solve this many times before the reported solve, as a host
    /// application does that solves repeatedly.
    #[arg(long, default_value_t = 0)]
    warmup: u32,

    /// Time budget in ms (solver.time_budget_ms).
    #[arg(long, allow_negative_numbers = true, value_parser = finite, help_heading = "Problem options")]
    time: Option<f64>,
    /// How long to search for good places (solver.effort); low skips the local search.
    #[arg(long, value_parser = ["low", "medium", "high"], help_heading = "Problem options")]
    effort: Option<String>,
    /// Degradation ladder, comma-separated steps (degrade), e.g. `wrap,distant,omit`;
    /// `omit` alone turns the ladder off.
    #[arg(long, value_delimiter = ',', help_heading = "Problem options")]
    degrade: Option<Vec<String>>,
    /// Preset (preset).
    #[arg(long, value_parser = ["auto", "scatter", "map", "graph", "illustration", "none"], help_heading = "Problem options")]
    preset: Option<String>,
    /// How hard to try to place every label (placement.aggressiveness); high leaves less
    /// room around labels and searches leaders finer, no level changes the type size
    /// [default: medium].
    #[arg(long, value_parser = ["low", "medium", "high"], help_heading = "Problem options")]
    aggressiveness: Option<String>,
    /// Canvas size as WxH, e.g. 800x600 (canvas.width and canvas.height; the other canvas
    /// options are kept). Without a canvas: the background's size, else unbounded.
    #[arg(long, value_name = "WxH", value_parser = parse_canvas, help_heading = "Problem options")]
    canvas: Option<(f64, f64)>,
    /// Background file, relative to the current directory: .svg (obstacles.svg) or a
    /// raster image .png/.jpg/.webp (obstacles.raster).
    #[arg(long, help_heading = "Problem options")]
    background: Option<PathBuf>,
    /// Default font size in px (defaults.font.size).
    #[arg(long, allow_negative_numbers = true, value_parser = finite, help_heading = "Problem options")]
    font_size: Option<f64>,
    /// Place at most this many labels, in priority order (priority.budget.max_labels).
    #[arg(long, help_heading = "Problem options")]
    max_labels: Option<u64>,
    /// Omission mode (priority.omission).
    #[arg(long, value_parser = ["strict", "prefix"], help_heading = "Problem options")]
    omission: Option<String>,

    /// CSV file with anchors (UTF-8; commas, semicolons or tabs), or `-` for stdin: one item
    /// per row, with x, y and label columns; the other columns become attrs (numbers where
    /// they parse as numbers).
    #[arg(long, help_heading = "CSV input")]
    anchors: Option<String>,
    /// Column of the x coordinates.
    #[arg(long, default_value = "x", help_heading = "CSV input")]
    x_col: String,
    /// Column of the y coordinates.
    #[arg(long, default_value = "y", help_heading = "CSV input")]
    y_col: String,
    /// Column of the label texts; rows with an empty label get no label (their points
    /// become obstacles of class `points`).
    #[arg(long, default_value = "label", help_heading = "CSV input")]
    labels_col: String,
    /// Column of the item ids [default: the row index, from 0].
    #[arg(long, help_heading = "CSV input")]
    id_col: Option<String>,
    /// Column of the item priorities (numbers; an empty cell leaves the item without one).
    #[arg(long, help_heading = "CSV input")]
    priority_col: Option<String>,
}

/// The arguments of `render`.
#[derive(clap::Args)]
struct RenderArgs {
    /// Problem JSON file, or `-` for stdin.
    problem: String,
    /// Result JSON file of this problem (from `place`), or `-` for stdin.
    result: String,
    /// Output file: SVG, or PNG when it ends in .png, with the labels in the problem's own
    /// fonts; `-` writes the SVG to stdout.
    #[arg(short, long, default_value = "-")]
    output: PathBuf,
}

/// The arguments of `validate`.
#[derive(clap::Args)]
struct ValidateArgs {
    /// Problem JSON file, or `-` for stdin.
    problem: String,
    /// Print the report as JSON.
    #[arg(long)]
    json: bool,
}

/// The arguments of `bench`.
#[derive(clap::Args)]
struct BenchArgs {
    /// Problem suite: quick or full.
    #[arg(long, default_value = "quick", value_parser = ["quick", "full"])]
    suite: String,
    /// Also run the built-in reference solvers, naive and greedy.
    #[arg(long)]
    references: bool,
    /// Measure the performance targets.
    #[arg(long)]
    perf: bool,
    /// results.json of an earlier run, as of the previous release: print the changes.
    #[arg(long)]
    previous: Option<PathBuf>,
    /// Runs per problem.
    #[arg(long)]
    runs: Option<u32>,
    /// Output directory of the run (results.json, the results and their pictures).
    #[arg(short, long, default_value = "bench-report")]
    output: PathBuf,
    /// Repository root (defaults to the nearest ancestor containing bench/run.py).
    #[arg(long)]
    repo: Option<PathBuf>,
    /// Further arguments for bench/run.py (after `--`).
    #[arg(last = true)]
    args: Vec<String>,
}

/// The arguments of `serve`.
#[derive(clap::Args)]
struct ServeArgs {
    /// Port to listen on (0: a free one, named in the first line on stderr).
    #[arg(long, default_value_t = 7077)]
    port: u16,
    /// Address to listen on (127.0.0.1: this machine only; 0.0.0.0: every interface).
    #[arg(long, default_value = "127.0.0.1")]
    host: String,
    /// Let problems read files: the backgrounds and fonts they name.
    #[arg(long)]
    allow_files: bool,
    /// Requests solved at the same time [default: the number of CPUs].
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..))]
    workers: Option<u16>,
    /// Largest request body in MiB; a larger one is answered with HTTP 413.
    #[arg(long, default_value_t = 64, value_parser = clap::value_parser!(u32).range(1..=4095))]
    max_body: u32,
}

/// Why a command failed.
enum Failure {
    /// An invalid problem: its errors (exit code 1).
    Invalid(Vec<Issue>),
    /// Another invalid input, e.g. a CSV or a result (exit code 1).
    Input(String),
    /// Anything else (exit code 2).
    Other(String),
    /// Nobody reads stdout any more, as after `| head` (exit code 2, no message).
    ClosedPipe,
}

impl From<String> for Failure {
    fn from(e: String) -> Failure {
        Failure::Other(e)
    }
}

/// A number that JSON has (`parse` alone takes `inf` and `nan`, too).
fn finite(s: &str) -> Result<f64, String> {
    let x = s.parse().ok().filter(|x: &f64| x.is_finite());
    x.ok_or_else(|| "not a finite number".to_string())
}

/// `--canvas WxH`.
fn parse_canvas(s: &str) -> Result<(f64, f64), String> {
    s.split_once(['x', 'X'])
        .and_then(|(w, h)| Some((finite(w.trim()).ok()?, finite(h.trim()).ok()?)))
        .ok_or_else(|| "expected WxH, e.g. 800x600".to_string())
}

/// Read a text input (`-` = stdin), without a leading UTF-8 byte order mark.
fn read_input(path: &str) -> Result<String, String> {
    let mut s = String::new();
    if path == "-" {
        std::io::stdin()
            .read_to_string(&mut s)
            .map_err(|e| format!("stdin: {e}"))?;
    } else {
        s = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    }
    Ok(without_bom(s))
}

/// The text without a leading byte order mark.
fn without_bom(mut s: String) -> String {
    if s.starts_with('\u{feff}') {
        s.drain(..'\u{feff}'.len_utf8());
    }
    s
}

/// Write an output (`-` = stdout).
fn write_output(path: &Path, data: &[u8]) -> Result<(), Failure> {
    if path == Path::new("-") {
        let mut out = std::io::stdout().lock();
        return out
            .write_all(data)
            .and_then(|_| out.write_all(b"\n"))
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::BrokenPipe => Failure::ClosedPipe,
                _ => Failure::Other(format!("stdout: {e}")),
            });
    }
    let failure = |e: std::io::Error| Failure::Other(format!("{}: {e}", path.display()));
    let mut file = std::fs::File::create(path).map_err(failure)?;
    file.write_all(data).map_err(|e| {
        // the next program would take a part for the whole (a device or a pipe stays)
        if file.metadata().is_ok_and(|m| m.is_file()) {
            let _ = std::fs::canonicalize(path).and_then(std::fs::remove_file);
        }
        failure(e)
    })
}

fn env_for(path: Option<&str>) -> NativeEnv {
    match path
        .filter(|p| *p != "-")
        .and_then(|p| Path::new(p).parent().map(|d| d.to_path_buf()))
    {
        Some(d) if !d.as_os_str().is_empty() => NativeEnv::with_base_dir(d),
        _ => NativeEnv::new(),
    }
}

/// Print a line on stderr. A closed stderr or a full disk behind it is no reason to fail
/// (`eprintln!` panics).
fn say(line: &str) {
    let _ = writeln!(std::io::stderr(), "{line}");
}

fn print_issues(kind: &str, issues: &[Issue]) {
    for e in issues {
        let pointer = if e.pointer.is_empty() {
            "/"
        } else {
            &e.pointer
        };
        say(&format!("{kind:<7} {pointer} [{}] {}", e.code, e.message));
    }
}

fn print_report(r: &Report) {
    print_issues("error", &r.errors);
    print_issues("warning", &r.warnings);
}

/// The JSON type name, as in validation messages.
fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Set the option at `path` (a command-line flag) in the problem, creating the objects on
/// the way. A value on the way that is not an object is an invalid problem.
fn set_option(p: &mut Value, path: &[&str], value: Value) -> Result<(), Issue> {
    let mut cur = p;
    let mut pointer = String::new();
    for (k, key) in path.iter().enumerate() {
        let Value::Object(o) = cur else {
            return Err(Issue::new(
                if pointer.is_empty() { "/" } else { &pointer }.to_string(),
                "type",
                format!(
                    "expected object, got {} (a command-line option sets a field in it)",
                    type_name(cur)
                ),
            ));
        };
        pointer.push('/');
        pointer.push_str(key);
        if k + 1 == path.len() {
            o.insert(key.to_string(), value);
            return Ok(());
        }
        cur = o.entry(key.to_string()).or_insert_with(|| json!({}));
    }
    Ok(())
}

fn main() -> ExitCode {
    #[cfg(feature = "mimalloc")]
    keep_freed_memory();
    let cli = Cli::parse();
    match run(cli) {
        Ok(code) => code,
        Err(Failure::Invalid(errors)) => {
            print_issues("error", &errors);
            ExitCode::from(1)
        }
        Err(Failure::Input(e)) => {
            say(&format!("label-anything: {e}"));
            ExitCode::from(1)
        }
        Err(Failure::Other(e)) => {
            say(&format!("label-anything: {e}"));
            ExitCode::from(2)
        }
        Err(Failure::ClosedPipe) => ExitCode::from(2),
    }
}

fn run(cli: Cli) -> Result<ExitCode, Failure> {
    match cli.cmd {
        Cmd::Place(args) => place(args),
        Cmd::Render(args) => render(args),
        Cmd::Validate(args) => validate(args),
        Cmd::Bench(args) => bench(args),
        Cmd::Serve(args) => serve::serve(args),
    }
}

/// The problem of `place` (a JSON file, or built from the CSV of `--anchors`) and the
/// environment that resolves its relative file paths.
fn load_problem(args: &PlaceArgs) -> Result<(Value, NativeEnv), Failure> {
    match (&args.problem, &args.anchors) {
        (Some(path), None) => {
            let text = read_input(path)?;
            let v = label_anything::parse_json(&text).map_err(|e| Failure::Invalid(vec![e]))?;
            Ok((v, env_for(Some(path))))
        }
        (None, Some(csv_path)) => {
            let opts = csv::CsvOpts {
                x_col: args.x_col.clone(),
                y_col: args.y_col.clone(),
                labels_col: args.labels_col.clone(),
                id_col: args.id_col.clone(),
                priority_col: args.priority_col.clone(),
            };
            let name = if csv_path == "-" { "stdin" } else { csv_path };
            let v = csv::problem_from_csv(&read_input(csv_path)?, name, &opts)
                .map_err(Failure::Input)?;
            Ok((v, NativeEnv::new()))
        }
        (Some(_), Some(_)) => Err(Failure::Other(
            "give either a problem file or --anchors, not both".into(),
        )),
        (None, None) => Err(Failure::Other("missing problem file (or --anchors)".into())),
    }
}

/// The fields of the problem that the options of `place` set: path and value.
fn problem_options(args: &PlaceArgs) -> Result<Vec<(&'static [&'static str], Value)>, Failure> {
    let mut options: Vec<(&[&str], Value)> = Vec::new();
    if let Some(t) = args.time {
        options.push((&["solver", "time_budget_ms"], json!(t)));
    }
    if let Some(e) = &args.effort {
        options.push((&["solver", "effort"], json!(e)));
    }
    if let Some(d) = &args.degrade {
        options.push((&["degrade"], json!(d)));
    }
    if let Some(o) = &args.omission {
        options.push((&["priority", "omission"], json!(o)));
    }
    if let Some(m) = args.max_labels {
        options.push((&["priority", "budget", "max_labels"], json!(m)));
    }
    if let Some(ps) = &args.preset {
        options.push((&["preset"], json!(ps)));
    }
    if let Some(a) = &args.aggressiveness {
        options.push((&["placement", "aggressiveness"], json!(a)));
    }
    if let Some(fs) = args.font_size {
        options.push((&["defaults", "font", "size"], json!(fs)));
    }
    if let Some((w, h)) = args.canvas {
        options.push((&["canvas", "width"], json!(w)));
        options.push((&["canvas", "height"], json!(h)));
    }
    if let Some(bg) = &args.background {
        let ext = bg
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        // relative to the current directory, not to the problem file
        let path = std::path::absolute(bg)
            .map_err(|e| format!("{}: {e}", bg.display()))?
            .to_string_lossy()
            .into_owned();
        if ext == "svg" {
            options.push((&["obstacles", "svg"], json!({"path": path})));
        } else {
            options.push((&["obstacles", "raster"], json!({"source": path})));
        }
    }
    if args.debug_svg.is_some() {
        options.push((&["output", "debug_svg"], json!(true)));
    }
    Ok(options)
}

fn place(args: PlaceArgs) -> Result<ExitCode, Failure> {
    let stdout = Some(Path::new("-"));
    if args.debug_svg.as_deref() == stdout && Some(args.output.as_path()) == stdout {
        return Err(Failure::Other(
            "only one of --output and --debug-svg can go to stdout".into(),
        ));
    }
    let (mut p, mut env) = load_problem(&args)?;
    let errors: Vec<Issue> = problem_options(&args)?
        .into_iter()
        .filter_map(|(path, value)| set_option(&mut p, path, value).err())
        .collect();
    if !errors.is_empty() {
        return Err(Failure::Invalid(errors));
    }
    let report = label_anything::validate(&p);
    print_report(&report);
    if !report.valid {
        return Ok(ExitCode::from(1));
    }
    let validation_warnings = report.warnings.clone();
    // without a clock there are no wall-clock guards
    env.clock = !args.no_clock;
    for _ in 0..args.warmup {
        label_anything::place_validated(&p, &env, label_anything::validate(&p))
            .map_err(|e| e.to_string())?;
    }
    let mut result =
        label_anything::place_validated(&p, &env, report).map_err(|e| e.to_string())?;
    // warnings found while preparing (the validation warnings are printed already)
    let more: Vec<Issue> = result_warnings(&result)
        .into_iter()
        .filter(|w| {
            !validation_warnings
                .iter()
                .any(|v| (&v.pointer, &v.code, &v.message) == (&w.pointer, &w.code, &w.message))
        })
        .collect();
    print_issues("warning", &more);
    if let Some(path) = args.debug_svg {
        if let Some(svg) = result["debug_svg"].as_str() {
            write_output(&path, svg.as_bytes())?;
        }
        result["debug_svg"] = Value::Null;
    }
    let text = if args.pretty {
        serde_json::to_string_pretty(&result)
    } else {
        serde_json::to_string(&result)
    }
    .map_err(|e| e.to_string())?;
    write_output(&args.output, text.as_bytes())?;
    Ok(ExitCode::SUCCESS)
}

/// The `warnings` of a result.
fn result_warnings(result: &Value) -> Vec<Issue> {
    result["warnings"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|w| {
            let s = |k: &str| w[k].as_str().unwrap_or("").to_string();
            Issue::new(s("pointer"), &s("code"), s("message"))
        })
        .collect()
}

/// The font files that a problem's texts were measured with, by the family that the result
/// gives them: `(family, file content)`.
fn label_fonts(
    problem: &Value,
    result: &Value,
    env: &NativeEnv,
) -> Result<Vec<(String, Vec<u8>)>, Failure> {
    let mut fonts: Vec<(String, Vec<u8>)> = Vec::new();
    let of_all = &problem["defaults"]["font"]["file"];
    let empty = Vec::new();
    let items = problem["items"].as_array().unwrap_or(&empty);
    let placements = result["placements"].as_array().unwrap_or(&empty);
    for (item, placement) in items.iter().zip(placements) {
        let label = &item["label"];
        let parts = label["parts"].as_array().unwrap_or(&empty);
        let placed = placement["parts"].as_array().unwrap_or(&empty);
        let texts = std::iter::once((label, placement)).chain(parts.iter().zip(placed));
        for (spec, laid_out) in texts {
            let file = [&spec["font"]["file"], &label["font"]["file"], of_all];
            let file = file.into_iter().find_map(|v| v.as_str());
            let family = laid_out["text"]["font_family"].as_str();
            let (Some(file), Some(family)) = (file, family) else {
                continue;
            };
            if fonts.iter().any(|(f, _)| f == family) {
                continue;
            }
            let bytes = label_anything::font_bytes(file, env)
                .map_err(|e| Failure::Other(format!("{file}: {e}")))?;
            fonts.push((family.to_string(), bytes));
        }
    }
    Ok(fonts)
}

fn render(args: RenderArgs) -> Result<ExitCode, Failure> {
    let RenderArgs {
        problem,
        result,
        output,
    } = args;
    let p = label_anything::parse_json(&read_input(&problem)?)
        .map_err(|e| Failure::Invalid(vec![e]))?;
    let report = label_anything::validate(&p);
    if !report.valid {
        print_report(&report);
        return Ok(ExitCode::from(1));
    }
    let r: Value = serde_json::from_str(&read_input(&result)?)
        .map_err(|e| Failure::Input(format!("{result}: invalid JSON: {e}")))?;
    check_result(&p, &r)
        .map_err(|e| Failure::Input(format!("{result} is not a result of {problem}: {e}")))?;
    // the solve's warnings: those of the validation, and what it found while preparing
    print_issues("warning", &result_warnings(&r));
    let env = env_for(Some(&problem));
    let svg = label_anything::render_svg(&p, &r, &env).map_err(|e| e.to_string())?;
    let png = output
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if png {
        write_output(&output, &svg_to_png(&svg, &label_fonts(&p, &r, &env)?)?)?;
    } else {
        write_output(&output, svg.as_bytes())?;
    }
    Ok(ExitCode::SUCCESS)
}

fn validate(args: ValidateArgs) -> Result<ExitCode, Failure> {
    let text = read_input(&args.problem)?;
    let report = label_anything::validate_json(&text);
    if args.json {
        let report = serde_json::to_string_pretty(&report).unwrap_or_default();
        write_output(Path::new("-"), report.as_bytes())?;
    } else {
        print_report(&report);
        if report.valid {
            say("valid");
        }
    }
    Ok(if report.valid {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    })
}

fn bench(args: BenchArgs) -> Result<ExitCode, Failure> {
    let root = match args.repo {
        Some(r) => r,
        None => {
            let mut d = std::env::current_dir().map_err(|e| e.to_string())?;
            loop {
                if d.join("bench/run.py").exists() {
                    break d;
                }
                if !d.pop() {
                    return Err(Failure::Other("bench/run.py not found; pass --repo".into()));
                }
            }
        }
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let python = std::env::var_os("LA_BENCH_PYTHON")
        .map(PathBuf::from)
        .or_else(|| {
            [
                root.join("bench/.venv/bin/python"),
                root.join("bench/.venv/Scripts/python.exe"),
            ]
            .into_iter()
            .find(|p| p.exists())
        })
        .unwrap_or_else(|| PathBuf::from("python3"));
    let mut cmd = std::process::Command::new(&python);
    cmd.arg(root.join("bench/run.py"))
        .arg("--suite")
        .arg(&args.suite)
        .arg("--out")
        .arg(&args.output)
        .arg("--engine")
        .arg(exe);
    if args.references {
        cmd.arg("--references");
    }
    if args.perf {
        cmd.arg("--perf");
    }
    if let Some(p) = args.previous {
        cmd.arg("--previous").arg(p);
    }
    if let Some(n) = args.runs {
        cmd.arg("--runs").arg(n.to_string());
    }
    cmd.args(&args.args);
    let status = cmd
        .status()
        .map_err(|e| format!("{}: {e}", python.display()))?;
    Ok(if status.success() {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    })
}

/// Check that a result belongs to a problem: of this format version, with one placement per
/// item, with the item's id, in input order.
fn check_result(problem: &Value, result: &Value) -> Result<(), String> {
    if result["version"] != "1" {
        return Err(format!(
            "its version must be \"1\", not {}",
            result["version"]
        ));
    }
    let placements = result["placements"]
        .as_array()
        .ok_or("it has no \"placements\" array")?;
    let items = problem["items"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if placements.len() != items.len() {
        return Err(format!(
            "{} placements for {} items",
            placements.len(),
            items.len()
        ));
    }
    for (k, (pl, it)) in placements.iter().zip(items).enumerate() {
        let item_id = it["id"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| k.to_string());
        let id = pl["id"].as_str().unwrap_or("");
        if id != item_id {
            return Err(format!("placement {k} is '{id}', item {k} is '{item_id}'"));
        }
    }
    Ok(())
}

/// Rasterize an SVG (the debug overlay) to PNG with the bundled Noto Sans and `label_fonts`.
#[cfg(feature = "png")]
fn svg_to_png(svg: &str, label_fonts: &[(String, Vec<u8>)]) -> Result<Vec<u8>, String> {
    use resvg::{tiny_skia, usvg};
    let mut opt = usvg::Options::default();
    let fonts = opt.fontdb_mut();
    fonts.load_font_data(include_bytes!("../assets/NotoSans-Regular.ttf").to_vec());
    fonts.load_font_data(include_bytes!("../assets/NotoSans-Bold.ttf").to_vec());
    fonts.set_sans_serif_family("Noto Sans");
    for (family, bytes) in label_fonts {
        let source = usvg::fontdb::Source::Binary(std::sync::Arc::new(bytes.clone()));
        // the overlay names them as the result does, not by the name inside the file
        for id in fonts.load_font_source(source) {
            if let Some(mut face) = fonts.face(id).cloned() {
                let language = usvg::fontdb::Language::English_UnitedStates;
                face.families.insert(0, (family.clone(), language));
                fonts.push_face_info(face);
            }
        }
    }
    let tree =
        usvg::Tree::from_str(svg, &opt).map_err(|e| format!("cannot render the SVG: {e}"))?;
    let size = tree.size().to_int_size();
    let (width, height) = (size.width(), size.height());
    // the picture is in memory twice, with four bytes per pixel
    if u64::from(width) * u64::from(height) > 400_000_000 {
        return Err(format!(
            "a PNG of {width} x {height} pixels is too large (400 million at most); write .svg instead"
        ));
    }
    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or("the image is empty")?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    pixmap
        .encode_png()
        .map_err(|e| format!("cannot encode the PNG: {e}"))
}

#[cfg(not(feature = "png"))]
fn svg_to_png(_svg: &str, _label_fonts: &[(String, Vec<u8>)]) -> Result<Vec<u8>, String> {
    Err("PNG output needs the `png` feature of label-anything-cli; write .svg instead".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_on_wrong_types_are_issues() {
        let mut p = json!({"solver": "fast", "items": []});
        let e = set_option(&mut p, &["solver", "effort"], json!("low")).unwrap_err();
        assert_eq!((e.pointer.as_str(), e.code.as_str()), ("/solver", "type"));
        let mut p = json!([]);
        let e = set_option(&mut p, &["preset"], json!("map")).unwrap_err();
        assert_eq!(e.pointer, "/");
        let mut p = json!({"canvas": {"width": 1, "region": [0, 0, 1, 1]}, "items": []});
        set_option(&mut p, &["canvas", "width"], json!(800)).unwrap();
        set_option(&mut p, &["priority", "budget", "max_labels"], json!(3)).unwrap();
        assert_eq!(p["canvas"], json!({"width": 800, "region": [0, 0, 1, 1]}));
        assert_eq!(p["priority"]["budget"]["max_labels"], 3);
    }

    #[test]
    fn canvas_sizes() {
        assert_eq!(parse_canvas("800x600"), Ok((800.0, 600.0)));
        assert_eq!(parse_canvas("800X600.5"), Ok((800.0, 600.5)));
        for bad in ["800x", "800,600", "infx600"] {
            assert!(parse_canvas(bad).is_err());
        }
    }

    #[test]
    fn results_of_other_problems() {
        let p = json!({"items": [{"id": "a"}, {}]});
        let r = |ids: &[&str]| json!({"version": "1", "placements": ids.iter().map(|i| json!({"id": i})).collect::<Vec<_>>()});
        assert!(check_result(&p, &r(&["a", "1"])).is_ok());
        assert_eq!(
            check_result(&p, &r(&["a"])).unwrap_err(),
            "1 placements for 2 items"
        );
        assert_eq!(
            check_result(&p, &r(&["a", "b"])).unwrap_err(),
            "placement 1 is 'b', item 1 is '1'"
        );
        for other in [json!({}), json!({"version": "1"}), json!(null)] {
            assert!(check_result(&p, &other).is_err());
        }
    }
}
