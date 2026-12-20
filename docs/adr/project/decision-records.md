# Decision records

Major decisions are recorded as short, named records, one per topic and kept current.

## Context
Numbered records that were never changed collided on parallel branches and spread a topic
over chains of amendments; records that grew into histories and measurement logs hid the
decision.

## Decision
- **Major decisions only**: what shapes the format, the results every user sees, the
  architecture or how the project works. An option or a tuning needs no record.
- **Short**: a title and one or two sentences that state the decision; *Context*, the
  problem, in a few sentences; *Decision*, a few bullets; *Consequences* that still
  matter; *Alternatives* someone would propose again, one line each. At most the one or
  two numbers that justify the decision; no history, and nothing that the spec, another
  record or the code already says (cite them instead).
- **Named, not numbered**: `docs/adr/<area>/<name>.md`, cited as "ADR <area>/<name>", in
  the areas `architecture`, `text`, `obstacles`, `placement`, `priority`, `solver`,
  `motion` and `project`.
- **Kept current**: a changed decision is rewritten to its new state, and git keeps the
  earlier text; a record whose decision no longer matters is deleted.

## Consequences
The current decision on a topic is in one place and reads in a minute. The documentation
build lists the records and fails on a citation that names no record, so deleting or
renaming one means fixing its citations.
