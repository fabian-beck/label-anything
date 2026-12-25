/**
 * The solver with everything it can use: the bundled fonts, SVG and raster backgrounds
 * (`builtin.ts`). `lean.ts` is the one without.
 *
 * @module
 */

import type { LabelProblem, LabelResult, PlaceOptions } from "./api.js";
import { BUILTIN } from "./builtin.js";
import type { Env } from "./env.js";
import { type BudgetProfile, OptionsEnv, debugSvgUsing, placeUsing } from "./solve.js";
import * as solve from "./solve.js";
import type { SolveTrace } from "./trace.js";
import type { Issue } from "./validate.js";

export { OptionsEnv, validate, type BudgetProfile } from "./solve.js";

/** Solve a problem (an object or JSON text). Throws `PlaceError` if invalid. */
export function place(problem: LabelProblem | string, options: PlaceOptions = {}): LabelResult {
  return placeUsing(BUILTIN, problem, options);
}

/** Debug SVG overlay of a problem and a result. Throws `PlaceError` as `place` does. */
export function renderDebugSvg(problem: LabelProblem | string, result: LabelResult, env: Env = new OptionsEnv({})): string {
  return debugSvgUsing(BUILTIN, problem, result, env);
}

/** `solveTraced` of `solve.ts` with all backends. */
export function solveTraced(problem: unknown, env: Env, profile: BudgetProfile = "ts"): { result: Record<string, unknown>; trace: SolveTrace } {
  return solve.solveTraced(problem, env, profile, BUILTIN);
}

/** `solveWith` of `solve.ts` with all backends. */
export function solveWith(problem: unknown, env: Env, profile: BudgetProfile = "ts"): Record<string, unknown> {
  return solve.solveWith(problem, env, profile, BUILTIN);
}

/** `solveReported` of `solve.ts` with all backends. */
export function solveReported(problem: unknown, env: Env, warnings: Issue[], profile: BudgetProfile = "ts"): Record<string, unknown> {
  return solve.solveReported(problem, env, warnings, profile, BUILTIN);
}
