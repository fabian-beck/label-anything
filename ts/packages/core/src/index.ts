/**
 * @label-anything/core — pure TypeScript implementation of Label Anything.
 *
 * `place`, `validate` and `renderDebugSvg` follow the API in `api.ts`; the solver is a
 * line-by-line port of the Rust core (PORTING.md) and makes the same decisions
 * for the same iteration counts. `placeWith(env, problem)` solves with a custom
 * {@link Env} (clock, files, callbacks, SVG backend).
 */
export type {
  Anchor,
  Box,
  CandidateInfo,
  FontSpec,
  Label,
  LabelAnythingApi,
  LabelItem,
  LabelPlacement,
  LabelProblem,
  LabelResult,
  Leader,
  Issue,
  PlaceOptions,
  Point,
  Polyline,
  PriorityValue,
  Rect4,
  RgbaPixels,
  Ring,
  Stats,
  TextMetrics,
  ValidationReport,
  VectorLayer,
  WarmStart,
} from "./api.js";
export { PlaceError } from "./api.js";
export { VERSION } from "./version.js";
export { place, validate, renderDebugSvg, type BudgetProfile } from "./place.js";
export { BasicEnv, BUILTIN_SVG, type Env, type Geom, type SvgBackend, type SvgDoc } from "./env.js";
// the point and the rectangle that `Env` and `Geom` name: an environment or an SVG backend
// of your own needs them
export { P, Rect } from "./geom/index.js";
export type {
  SolveTrace,
  TraceCandidate,
  TraceChange,
  TraceEvent,
  TraceFate,
  TraceItem,
  TracePhase,
  TraceVariant,
} from "./trace.js";

import type { LabelResult, ValidationReport } from "./api.js";
import type { Env } from "./env.js";
import { PlaceError } from "./api.js";
import { solveReported, solveTraced, solveWith, type BudgetProfile } from "./place.js";
import type { SolveTrace } from "./trace.js";
import { Issue } from "./validate.js";

/**
 * Solve a problem (an object) with a custom environment. Throws `PlaceError` if the
 * problem is invalid. `profile: "rust"` uses the Rust core's per-implementation
 * constants (default time budget and search steps per ms), for parity tests.
 */
export function placeWith(env: Env, problem: unknown, profile: BudgetProfile = "ts"): LabelResult {
  return solveWith(problem, env, profile) as unknown as LabelResult;
}

/**
 * Solve a problem and record what the solver decided, step by step (ADR project/solve-traces;
 * TypeScript only): candidate generation, the greedy pass, every local-search move and the passes
 * after the search, each event with the placement changes it made. The result is the one
 * {@link placeWith} gives: tracing never changes a decision. Throws `PlaceError` if the
 * problem is invalid.
 */
export function placeTraced(env: Env, problem: unknown, profile: BudgetProfile = "ts"): { result: LabelResult; trace: SolveTrace } {
  const { result, trace } = solveTraced(problem, env, profile);
  return { result: result as unknown as LabelResult, trace };
}

/**
 * Solve a problem whose validation report (from {@link validate}) is already known; its
 * warnings are passed through to the result. Throws `PlaceError` if the report is not
 * valid or the problem cannot be prepared.
 */
export function placeValidated(env: Env, problem: unknown, report: ValidationReport, profile: BudgetProfile = "ts"): LabelResult {
  if (!report.valid) throw new PlaceError(report.errors);
  const warnings = report.warnings.map((w) => new Issue(w.pointer ?? "", w.code, w.message));
  return solveReported(problem, env, warnings, profile) as unknown as LabelResult;
}
