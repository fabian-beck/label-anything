# The documentation site

The site at <https://fabian-beck.github.io/label-anything/> is built from this directory and
`mkdocs.yml` with [MkDocs](https://www.mkdocs.org/) and
[Material for MkDocs](https://squidfunk.github.io/mkdocs-material/). It is written for the
people who use Label Anything. Notes for those who work on the engine are not on the site:
they are read here on GitHub.

## Where things go

| Section | Directory | What a page holds |
|---|---|---|
| Home | `index.md` | what it is, one live example, five lines of code |
| Gallery | `gallery.md` | live examples and the test suite's gallery |
| Get started | `getting-started/` | per language: install, one call, what comes back |
| Tutorials | `tutorials/` | one task each: the tested code, its result, what to change |
| How it works | `how-it-works/` | what the engine does and why, without every option |
| Reference | `reference/` | the API of each language, the formats, codes and defaults |
| Comparison | `comparison.md` | Label Anything next to other labeling tools |
| — | `adr/`, `project/` | for contributors, on GitHub only: [decisions](adr/README.md), [ablation study](project/ablation.md), [literature](project/literature/README.md) |

## How pages are written

* **Short sentences**: one statement each, at most 30 words, no filler, and the precise
  term (an item is *omitted*, not "left without a label"). The build fails on a longer
  sentence; `python3 docs/_hooks/la_docs.py [PAGE.md …]` lists them.
* **Lead with the task.** Code or a picture comes within the first screen of a tutorial
  and a getting-started page.
* **One place per topic**, linked rather than repeated. Exact rules, constants and every
  option belong in the Reference: the specification and the defaults table hold them.
  Other pages state the behaviour and link there.
* **Measurements belong to the comparison and the gallery**, computed from a run.
* **For users only.** Design decisions go into their record in `adr/`; a page cites one
  as "ADR <area>/<name>", which links to GitHub. Profiles, procedures and research go next to
  what they are about: `bench/README.md`, a package's README,
  `ts/packages/core/PORTING.md`, `project/literature/`.

## Building it

```sh
python3 -m venv .venv-docs && .venv-docs/bin/pip install -r docs/requirements.txt
.venv-docs/bin/mkdocs serve                  # http://127.0.0.1:8000, rebuilds on change
.venv-docs/bin/mkdocs build --strict         # as in CI
python3 examples/tutorials/run.py cli --cli rust/target/release/label-anything   # the tutorial programs
python3 examples/tutorials/make_figures.py --cli rust/target/release/label-anything   # the figures
python3 examples/showcase/make_showcase.py --cli rust/target/release/label-anything   # the live examples' figures
```

* Change a tutorial's code in `examples/tutorials/<language>/`; the page includes it by
  section (`--8<-- [start:name]` … `[end:name]` comments in the file).
* `examples/tutorials/data/make_data.py` writes the tutorial data; CI checks that the
  committed files are current (`--check`).
* The examples on the home page and the gallery are live where the playground is
  published. A figure's `data-la-example` starts `ts/packages/playground/src/showcase`.
  The chart and the map are ports of `examples/showcase/economies.py` and `europe.py`:
  change script and port together. The playground's browser test compares them.
* The specification, defaults, presets, expression grammar and API definitions are
  included from their source files: change them there.
* `adr/README.md` lists the records; `python3 docs/_hooks/la_docs.py --adr-index` writes
  the list, and the build fails while it is out of date or a record lacks its sections.
* The home page's header (`_overrides/home.html`) is live only with the playground next to
  the site, as on GitHub Pages: `mkdocs serve` shows its static logo. To see it live, build
  the playground (`npm run build -w @label-anything/playground`), copy
  `ts/packages/playground/dist/` to `site/playground/` after `mkdocs build` and serve
  `site/`.

The site is deployed to GitHub Pages after the CI run of a release tag (`v*`) and after
the weekly CI run of `main`. To publish a commit of `main` whose CI passed, dispatch the
Pages workflow (`.github/workflows/pages.yml`). Its run of the comparison and the test
suite runs again only what changed (`.github/workflows/site-run.yml`).
