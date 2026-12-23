/**
 * In place of `default-engine.ts` under the condition `label-anything-external`
 * (package.json, `imports`): a page whose engine runs in a worker sets it in its bundler and
 * does not ship `@label-anything/core` a second time.
 */
import type { Engine } from "./engine.js";

export const builtin: Engine = {
  place() {
    throw new Error(
      "@label-anything/extras: built without an engine (condition label-anything-external): pass `engine`, or call setDefaultEngine",
    );
  },
};
