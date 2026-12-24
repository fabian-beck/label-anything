# Comparison and test suite

The comparison with other labeling tools has a small set of problems of its own, which
every tool solves at its defaults; the regression suite, which tests Label Anything's
features and guards its releases, compares it with no other tool.

## Context
One suite both tested every feature before a release and compared the engine with other
tools, on problems that used features the other tools lack, with the engine tuned to each
problem and the tools at their defaults.

## Decision
The Comparison page states the method in full. Its decisions:
- **Two suites** sharing the evaluator, renderer and adapters: the *comparison*
  (`bench/compare`) compares Label Anything with other tools; the *regression suite* (the
  rest of `bench/`) tests it against its own previous releases.
- **One problem all tools solve**: points with one line of text each, priorities, and
  unlabeled points or edges that labels may cover.
- **Widely used tools**, one per family, that place labels themselves, are open source and
  maintained, and run headless from pinned packages.
- **Defaults for everyone**, Label Anything included. Each tool is told what the problem
  states, and time limits become iteration limits.
- **Obstacles are not compared**: the other tools can only forbid an obstacle, where Label
  Anything pays a cost for covering it, so they are not told the unlabeled points and edges
  and no measure counts what labels cover. Label Anything keeps its defaults, that cost
  included.
- **Measures without an engine threshold**: whether each label is readable, ambiguous, lost
  or not drawn, and the time, taken alike for every method.
- **The page states losses**: its summary names the problems on which another tool keeps
  more labels.

## Consequences
The comparison says nothing about the features only Label Anything has; the Gallery
and the regression suite show those. At its defaults Label Anything keeps fewer labels than with a preset, and
on crowded scatterplots a tool that accepts longer distances or overlaps can keep more
readable labels.
