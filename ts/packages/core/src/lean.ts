/**
 * @label-anything/core/lean — `place` and `validate` of `@label-anything/core` without the
 * bundled fonts, SVG and raster backgrounds: less than half the code, for pages that measure
 * text themselves (`PlaceOptions.measure`) and describe their obstacles as geometry. The
 * layouts are the same; a problem that needs one of the parts throws a `PlaceError` that
 * says so.
 */
import type { LabelProblem, LabelResult, PlaceOptions } from "./api.js";
import { NO_BACKENDS } from "./backends.js";
import type { Env } from "./env.js";
import { type BudgetProfile, placeUsing, solveWith } from "./solve.js";

export type * from "./types.js";
export { PlaceError } from "./api.js";
export { VERSION } from "./version.js";
export { validate } from "./solve.js";

/** `place` of `@label-anything/core`, without fonts, SVG and rasters. */
export function place(problem: LabelProblem | string, options: PlaceOptions = {}): LabelResult {
  return placeUsing(NO_BACKENDS, problem, options);
}

/** `placeWith` of `@label-anything/core`; the environment may bring an SVG backend. */
export function placeWith(env: Env, problem: unknown, profile: BudgetProfile = "ts"): LabelResult {
  return solveWith(problem, env, profile, NO_BACKENDS) as unknown as LabelResult;
}
