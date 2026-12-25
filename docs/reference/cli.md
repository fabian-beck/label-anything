# Command line and HTTP

The commands of `label-anything` and `label-anything-ts`, and the HTTP server. To install them
and run a first command, see [Get started](../getting-started/cli.md).

For all commands, `-` stands for stdin or stdout. Errors and warnings go to stderr.

## place

`place problem.json -o result.json` solves a problem.

| Option | Meaning |
|---|---|
| `-o`, `--output` | the file for the result (default: stdout) |
| `--pretty` | indents the JSON |
| `--debug-svg out.svg` | also draws the [debug overlay](../tutorials/debugging.md#the-debug-overlay), with heatmaps |
| `--warmup N` | solves the problem N times before, for measuring the time |

Some options set fields of the problem:

| Option | Field |
|---|---|
| `--background file` | `obstacles.svg` or `obstacles.raster` |
| `--canvas 800x600` | `canvas.width` and `canvas.height` |
| `--preset`, `--aggressiveness` | `preset`, `placement.aggressiveness` |
| `--font-size` | `defaults.font.size` |
| `--max-labels`, `--omission` | `priority.budget.max_labels`, `priority.omission` |
| `--degrade wrap,distant,omit` | `degrade` |
| `--effort`, `--time` | `solver.effort`, `solver.time_budget_ms` |

Relative paths on the command line start at the current directory, those in a problem at the
directory of its file.

### Anchors from a CSV file

`place --anchors file.csv` makes the problem from a CSV file with the columns `x`, `y` and
`label`:

```sh
--8<-- "examples/tutorials/cli/basics.sh:csv"
```

* `--x-col`, `--y-col` and `--labels-col` name other columns, `--id-col` and `--priority-col`
  those with ids and priorities.
* All other columns become [attributes](problem.md#items).
* Rows with an empty label become obstacles of the class `points`.

## render

`render problem.json result.json -o overlay.svg` draws the debug overlay of a result. If the
name ends in `.png`, it writes a PNG.

## validate

`validate problem.json` prints the errors and warnings of a problem. `--json` prints the
[report](errors.md) instead.

```sh
--8<-- "examples/tutorials/cli/basics.sh:invalid"
```

```text
error   /items/0/anchor/y [required] missing required property 'y'
error   /items/0/label [required] missing required property 'label'
exit code 1
```

It does not read the files that a problem names; only `place` does.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | an invalid problem, CSV file or result |
| 2 | another error, such as a file that cannot be read |

## HTTP server

`serve` answers HTTP requests with a problem as the body:

| Request | Answer |
|---|---|
| `POST /place` | the result; for an invalid problem, HTTP 422 with `{"errors": […]}` |
| `POST /validate` | the report `{valid, errors, warnings}` |
| `GET /health` | `{"name": "label-anything", "version": …}` |

| Option | Meaning |
|---|---|
| `--host`, `--port` | where it listens (default: `127.0.0.1` and 7077) |
| `--workers` | requests solved at the same time (default: the number of CPUs) |
| `--max-body` | the largest body in MiB (default 64); a larger one gets HTTP 413 |
| `--allow-files` | lets problems read files although others can reach the server |

Problems may read files, such as backgrounds and fonts, only while the server listens on your
own machine. With `--allow-files` they always may, so anyone who can reach the server can read
files of the machine. Requests from web pages are allowed (CORS), but can never read files.
Relative paths start at the working directory of the server.

## The TypeScript CLI

`label-anything-ts`, in the npm package `@label-anything/cli`, has the commands `place`,
`validate` and `render` with the same options and exit codes. It runs in Node, without CSV
input, PNG output or a server. `--engine wasm` solves with `@label-anything/wasm`.

```sh
--8<-- "examples/tutorials/cli/ts-cli.sh:ts"
```

Until it is on npm, pack it with the other [packages](../getting-started/javascript.md#install),
adding `-w @label-anything/cli`, and install the tarballs with `npm install -g`.
