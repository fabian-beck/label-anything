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
| `--no-clock` | solves without the [time limits](placement.md#the-time-budget), so that the result does not depend on how busy the machine is |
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
* The file is UTF-8 text. Commas separate its fields, or semicolons or tabs if the header has
  no comma. Numbers have a decimal point.
* A row with more fields than the header, a quote that is not closed, and an id that is empty
  or given twice are errors.

## render

`render problem.json result.json -o overlay.svg` draws the debug overlay of a result. If the
name ends in `.png`, it writes a PNG, of at most 400 million pixels.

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

A label without a place is not an error. If you need every label, check the
[statistics](result.md#statistics) of the result, here with [jq](https://jqlang.org/):

```sh
--8<-- "examples/tutorials/cli/basics.sh:check"
```

## HTTP server

`serve` answers HTTP requests with a problem as the body:

| Request | Answer |
|---|---|
| `POST /place` | the result |
| `POST /validate` | the report `{valid, errors, warnings}` |
| `GET /health` | `{"name": "label-anything", "version": …}` |

| Option | Meaning |
|---|---|
| `--host`, `--port` | where it listens (default: `127.0.0.1` and 7077; port 0 takes a free one, which stderr names) |
| `--workers` | requests solved at the same time (default: the number of CPUs); others wait |
| `--max-body` | the largest body in MiB (default 64) |
| `--allow-files` | lets problems read files, such as backgrounds and fonts |

With `--allow-files`, anyone who can reach the server can see images, drawings and fonts of the
machine. Relative paths start at the working directory of the server. Requests from web pages
are allowed (CORS), but can never read files.

Every error has the form `{"errors": [{"pointer", "code", "message"}]}`:

| Status | Meaning |
|---|---|
| 422 | an invalid problem ([codes](errors.md)), or a file that cannot be read |
| 413 | the body is larger than `--max-body` |
| 408 | the body did not arrive within three minutes |
| 400, 404, 405 | the body is not UTF-8 text, or the path or the method is wrong |
| 500 | an error in the engine: please [report it](https://github.com/fabian-beck/label-anything/issues) |

### As a service

The server has no TLS, no access control and no log of the requests; a reverse proxy adds
them. Let the proxy wait as long as your longest solve and take bodies as large as your
largest problem (in nginx: `proxy_read_timeout`, by default 60 s, and `client_max_body_size`,
by default 1 MB).

SIGTERM and Ctrl-C end the server after the requests in progress, at most 8 seconds later.

Reading a problem takes up to 100 times its size in memory. Allow the service `--workers` ×
`--max-body` × 100, which is 3.2 GB in this unit for systemd. An image can take far more, up to
2.5 GB for a PNG of 90 kB: check the images of strangers first. `MIMALLOC_PURGE_DELAY=10`
returns memory to the system 10 ms after its use.

```ini
[Service]
ExecStart=/usr/local/bin/label-anything serve --workers 4 --max-body 8
Environment=MIMALLOC_PURGE_DELAY=10
DynamicUser=yes
ProtectHome=yes
MemoryMax=4G
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

## The TypeScript CLI

`label-anything-ts`, in the npm package `@label-anything/cli`, has the commands `place`,
`validate` and `render` with the same options and exit codes. It runs in Node, without CSV
input, PNG output or a server. `--engine wasm` solves with `@label-anything/wasm`, which also
reads JPEG and WebP images. Without it, `--time` needs a number 2.5 times as large for the same
result ([the time budget](placement.md#the-time-budget)).

```sh
--8<-- "examples/tutorials/cli/ts-cli.sh:ts"
```

Until it is on npm, pack it with the other [packages](../getting-started/javascript.md#install),
adding `-w @label-anything/cli`, and install the tarballs with `npm install -g`.
