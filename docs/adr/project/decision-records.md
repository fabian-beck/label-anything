# Decision records

Major decisions are recorded as short, named records, one per topic and kept current.

## Context
The records began as numbered ADRs that were never changed. They collided on parallel
branches and spread a topic over chains of amendments. Later they grew long: histories of
attempts, series of measurements and sub-rules that the spec already states, so that the
decision itself was hard to find.

## Decision
- **Major decisions only**: what shapes the format, the results every user sees, the
  architecture or how the project works. A small feature, an option or a tuning needs no
  record: the spec and the changelog say what it does.
- **As short and as understandable as possible.** A newcomer reads a record in a minute:
  a title, one or two sentences that state the decision, *Context* (the problem), *Decision*
  (the rule, a few bullets), *Consequences* (what it buys and costs), and *Alternatives*
  only for options someone would propose again, one line each. At most 350 words, most need fewer. The spec
  has the details; a record has one or two numbers, those that justify it.
- **Named, not numbered**: `docs/adr/<area>/<name>.md`, cited as "ADR <area>/<name>". The
  areas are `architecture`, `text`, `obstacles`, `placement`, `priority`, `solver`,
  `motion` and `project`.
- **Kept current**: when a decision changes, its record is rewritten to the new state; git
  keeps the earlier text. A record whose decision no longer matters is deleted.

## Consequences
A reader finds the current decision on a topic in one place and quickly; history and
detail are in git and the spec. The documentation build lists the records and fails on a
citation that names no record, so deleting or renaming one means fixing its citations.
