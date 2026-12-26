# The documentation site

The site at <https://fabian-beck.github.io/label-anything/> is built from this directory and
`mkdocs.yml` with [MkDocs](https://www.mkdocs.org/) and
[Material for MkDocs](https://squidfunk.github.io/mkdocs-material/). It is written for the
people who use Label Anything. Notes for those who work on the engine are not on the site;
[`CONTRIBUTING.md`](../CONTRIBUTING.md#repository-layout) says where they are.

## Where things go

| Section | Directory | What a page holds |
|---|---|---|
| Home | `index.md` | what it is, the live examples, a few lines of code |
| Gallery | `gallery.md` | pictures and their titles only, from the test suite's run |
| Get started | `getting-started/` | per language: install, one call, what comes back |
| Tutorials | `tutorials/` | one task each: the tested code, its result, what to change; and debugging |
| Reference | `reference/` | the API of each language, the formats, what the options do, codes and defaults |
| Comparison | `comparison.md` | Label Anything next to other labeling tools |
| How it works | the playground's `explain.html` | a real solve, step by step, in the browser |
| Playground | the playground | every option, live |

## How pages are written

A page is good when a reader who came with a question leaves understanding the answer.

* **Start from the reader's task.** Say first what the page helps with, then help with it.
  Leave out what the reader does not need for that task, however true it is.
* **Keep it small.** A reader should get through a page in one sitting, and through the
  whole site without feeling lost. What most readers never need stays in the Reference
  or in the repository.
* **Show, then explain.** An example, a picture or a short program comes before the rules
  behind it.
* **Explain a term before you rely on it**, or link to where it is explained. Call one
  thing by one name throughout (an item is *omitted*, not "left without a label").
* **Let sentences follow the thought.** Keep together what belongs together, and split
  what is really two ideas. A sentence full of parentheses, exceptions and qualifiers
  usually hides detail that belongs in the Reference.
* **One place per topic**, linked rather than repeated. Every option and its default
  belong in the Reference; the exact rules are in the specification
  ([`spec/spec.md`](../spec/spec.md)), which is not on the site. Other pages state the
  behaviour and link there.
* **Measurements belong to the comparison**, computed from a run.
* **No internals.** Nothing about how the project is made, tested or laid out: no design
  records, test suites, CI, or paths to the repository's own scripts. Install commands
  name only the paths a user needs.
* **Read it as a newcomer before you merge it**: someone who knows only the pages before
  it. Where they would stop and wonder, the page needs work.

## Improving the phrasing with a model

`tools/docs/rephrase.py` lets an OpenAI model improve the phrasing of a page, by the rules
above. It rewrites paragraphs, list items and tables, and leaves headings, code and included
files alone. A new text that loses a code span, a link, a number or a bold term, or that a
second request finds to say something else, is not taken.

```sh
python3 tools/docs/rephrase.py --estimate docs/tutorials/*.md         # the cost, without a key
OPENAI_API_KEY=… python3 tools/docs/rephrase.py docs/tutorials/priority.md
git diff --word-diff docs/tutorials/priority.md
```

Go page by page: read the diff against the program or the option that the page describes,
drop what is not better (`git checkout -p`), build the site and commit. The script does not
touch a page with changes that are not committed.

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
* Code on a page runs as pasted: the first block has the imports and reads the data, and a
  later one continues it. Where that is not so, the page says what is missing and links the
  complete program.
* The figure scripts need the packages of `bench/requirements.txt`. The two figures of the
  matplotlib helper are made only with `--python`, a Python that has `label_anything` and
  `label_anything_extras` with matplotlib.
* `examples/tutorials/data/make_data.py` writes the tutorial data; CI checks that the
  committed files are current (`--check`).
* The defaults and presets are included from their source files: change them there. The
  presets page includes them by line numbers, which must follow a change.
* The home page's header and the figures marked `data-la-example` are live only with the
  playground next to the site, as on GitHub Pages; `mkdocs serve` shows their static
  pictures. [The playground's README](../ts/packages/playground/README.md) says how they
  work. To see them live, build the playground
  (`npm run build -w @label-anything/playground`), copy `ts/packages/playground/dist/` to
  `site/playground/` after `mkdocs build` and serve `site/`.

The site is deployed to GitHub Pages after the CI run of a release tag (`v*`) and after
the weekly CI run of `main`. To publish a commit of `main` whose CI passed, dispatch the
Pages workflow (`.github/workflows/pages.yml`). The playground is the one that the commit's
CI run built and tested. The comparison and the gallery are made again; another tool is
solved again only where something changed (`.github/workflows/site-run.yml`).
