# Command line and HTTP

The commands of `label-anything`, its HTTP server, and `label-anything-ts`. To install it
and run a first command, see [Get started: Command line and HTTP](../getting-started/cli.md).

`label-anything` has the commands `place`, `render`, `validate`, `bench` and `serve`. For
every command, `-` means stdin or stdout.

## place

`place problem.json -o result.json` solves a problem. It prints validation errors and
warnings to stderr. Relative paths in the problem resolve against the problem file's
directory. Paths on the command line (`--background`) resolve against the current
directory.

Its options apply to a JSON problem and to one built [from a CSV file](#anchors-from-a-csv-file):

| Option | |
|---|---|
| `--debug-svg out.svg` | also writes the [debug overlay](../how-it-works/debugging.md), with cost heatmaps |
| `--time`, `--seed`, `--strategy` | set `solver.time_budget_ms`, `solver.seed` and `solver.strategy` (`greedy` skips the local search) |
| `--degrade` | sets the degradation ladder as comma-separated steps (`wrap,distant,omit`; `omit` alone turns it off) |
| `--aggressiveness LEVEL` | sets how hard the engine tries to place every label: `low`, `medium` (default) or `high` (`placement.aggressiveness`; [placement](../how-it-works/placement.md)) |
| `--preset`, `--canvas WxH`, `--font-size`, `--omission`, `--max-labels` | set those options; `--canvas` keeps the other canvas options |
| `--pretty` | indents the JSON |

The [quick start](../getting-started/cli.md#place-render-validate) shows `place`, `render`
and `validate` together.

## render

`render problem.json result.json -o overlay.svg` draws the overlay of an existing result.
It writes a PNG if the output name ends in `.png`. The problem must be valid, and the
result must belong to it: one placement per item, in order.

## validate

`validate problem.json` prints errors and warnings. It exits with 1 if the problem is
invalid. `--json` prints the report instead. Only `place` reads the files a problem names
(backgrounds, fonts).

## Exit codes

| Code | |
|---|---|
| 0 | success |
| 1 | invalid input: a problem that fails validation or is not JSON, an invalid CSV, the result of another problem |
| 2 | any other error: unreadable files, backgrounds or fonts that cannot be loaded |

## Anchors from a CSV file

`place --anchors file.csv` builds the problem from a CSV file with `x`, `y` and label
columns; `-` reads stdin.

* `--x-col`, `--y-col`, `--labels-col`, `--id-col` and `--priority-col` name the columns.
* Other columns become `attrs`, as numbers where they parse as numbers.
* Rows with an empty label become obstacles of class `points`.
* Coordinates and priorities must be finite numbers. An empty priority cell leaves the
  item without one.
* `--background` adds an SVG or raster file.

Errors name the row and column.

```sh
--8<-- "examples/tutorials/cli/basics.sh:csv"
```

## Invalid problems

```sh
--8<-- "examples/tutorials/cli/basics.sh:invalid"
```

```text
error   /items/0/anchor/y [required] missing required property 'y'
error   /items/0/label [required] missing required property 'label'
exit code 1
```

## HTTP server

`label-anything serve` answers HTTP requests with a problem as the request body:

| Request | Response |
|---|---|
| `POST /place` | the result, or HTTP 422 with `{"errors": [...]}` (also for malformed JSON) |
| `POST /validate` | the report (malformed JSON is a `parse` error in it) |
| `GET /health` | `{"name": "label-anything", "version": …}` |

* It listens on 127.0.0.1:7077 (`--host`, `--port`). It allows any origin (CORS), so a web
  page can use it.
* Problems may read files (backgrounds, fonts) only while it listens on a loopback
  address, or with `--allow-files`. On another `--host`, anyone who can reach the server
  could otherwise read files of the machine.
* A request from a web page (one with an `Origin` header) never reads files: any page in
  your browser can reach the server.
* Relative paths resolve against the server's working directory.
* A request body may have 64 MiB (`--max-body`). A larger one is answered with HTTP 413.
* An error inside the engine is HTTP 500 with `{"errors": [...]}`.
* Requests are solved side by side, one per worker (`--workers`, default: the number of
  CPUs).

The [quick start](../getting-started/cli.md#http-server) shows requests with `curl`.

## The TypeScript CLI

`label-anything-ts` (npm `@label-anything/cli`) runs `place`, `validate` and `render` on the
TypeScript engine. It takes the same options as `label-anything` and returns the same exit
codes. It has no CSV input, PNG output or server.

```sh
--8<-- "examples/tutorials/cli/ts-cli.sh:ts"
```

The npm package is not published yet. Pack it with its siblings as for
[JavaScript](../getting-started/javascript.md#install), adding `-w @label-anything/cli`.
Then `npm install -g` the tarballs. Once it is published,
`npm install -g @label-anything/cli` installs it.

## bench

`label-anything bench` runs the regression suite (`bench/run.py`) with this binary as the
`rust` solver. Its options are `--suite quick|full`, `--references`, `--gallery`, `--perf`,
`--gate` and `--previous results.json`. A site built with the run shows its pictures in the
[gallery](../gallery.md); [`bench/README.md`](gh:bench/README.md) covers the rest. The
[comparison](../comparison.md) with other labeling tools runs with
`python -m bench.compare`.

The scripts on this page are in [`examples/tutorials/cli`](gh:examples/tutorials/cli).
