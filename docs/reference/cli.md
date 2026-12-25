# Command line and HTTP

The commands of `label-anything`, its HTTP server, and `label-anything-ts`. To install it
and run a first command, see [Get started: Command line and HTTP](../getting-started/cli.md).

`label-anything` has the commands `place`, `render`, `validate` and `serve`. For
every command, `-` means stdin or stdout.

## place

`place problem.json -o result.json` solves a problem. It prints validation errors and
warnings to stderr. Relative paths in the problem resolve against the problem file's
directory. Paths on the command line (`--background`) resolve against the current
directory.

Its options apply to a JSON problem and to one built [from a CSV file](#anchors-from-a-csv-file):

| Option | |
|---|---|
| `--debug-svg out.svg` | also writes the [debug overlay](../tutorials/debugging.md), with cost heatmaps (`-`: to stdout, with the result in a file) |
| `--time`, `--effort` | set `solver.time_budget_ms` and `solver.effort` (`low` skips the local search) |
| `--degrade` | sets the degradation ladder as comma-separated steps (`wrap,distant,omit`; `omit` alone turns it off) |
| `--aggressiveness LEVEL` | sets how hard the engine tries to place every label: `low`, `medium` (default) or `high` (`placement.aggressiveness`; [placement](placement.md)) |
| `--preset`, `--canvas WxH`, `--font-size`, `--omission`, `--max-labels` | set those options; `--canvas` keeps the other canvas options |
| `--pretty` | indents the JSON |
| `--no-clock` | solves without the [wall-clock guards](placement.md#the-time-budget-is-a-budget-of-steps): the same result on any machine, however busy it is (its run times are 0) |

## render

`render problem.json result.json -o overlay.svg` draws the overlay of an existing result.
It writes a PNG if the output name ends in `.png`, with the labels in the problem's own fonts
(`font.file`) and at most 400 million pixels. The problem must be valid, its SVG backgrounds
readable, and the result must belong to it: one placement per item, in order.

## validate

`validate problem.json` prints errors and warnings. It exits with 1 if the problem is
invalid. `--json` prints the report instead. It does not read the files a problem names
(backgrounds, fonts).

```sh
--8<-- "examples/tutorials/cli/basics.sh:invalid"
```

```text
error   /items/0/anchor/y [required] missing required property 'y'
error   /items/0/label [required] missing required property 'label'
exit code 1
```

## Exit codes

| Code | |
|---|---|
| 0 | success |
| 1 | invalid input: a problem that fails validation or is not JSON, an invalid CSV, the result of another problem |
| 2 | any other error: unreadable files, backgrounds or fonts that cannot be loaded, wrong options, output that cannot be written |

After a failed write, as on a full disk, no part of the file is left.

A label that finds no place is not an error. A job that needs every label looks into the
[statistics](result.md#statistics) of the result, here with [jq](https://jqlang.org/):

```sh
--8<-- "examples/tutorials/cli/basics.sh:check"
```

## Anchors from a CSV file

`place --anchors file.csv` builds the problem from a CSV file with `x`, `y` and label
columns; `-` reads stdin.

* The file is UTF-8 text with a header line. Commas separate the fields, or semicolons or
  tabs if the header line has no comma. A field that contains the separator needs double
  quotes.
* `--x-col`, `--y-col`, `--labels-col`, `--id-col` and `--priority-col` name the columns.
* Other columns become `attrs`, as numbers where they parse as numbers.
* Rows with an empty label become obstacles of class `points`. Fields that a row lacks at
  its end are empty: Excel leaves them out.
* Coordinates and priorities must be finite numbers, with a decimal point. An empty
  priority cell leaves the item without one.
* `--background` adds an SVG or raster file.

A row with more fields than the header, a quote that is not closed, and an id that is empty
or given twice are errors. Errors name the row and column.

```sh
--8<-- "examples/tutorials/cli/basics.sh:csv"
```

## HTTP server

`label-anything serve` answers HTTP requests with a problem as the request body:

| Request | Response |
|---|---|
| `POST /place` | the result, or HTTP 422 with the errors of the problem (also for malformed JSON) |
| `POST /validate` | the report (malformed JSON is a `parse` error in it) |
| `GET /health` | `{"name": "label-anything", "version": …}`, also while every worker is busy |

* It listens on 127.0.0.1:7077 (`--host`, `--port`; port 0 takes a free one). Its first
  line on stderr names the address. It allows any origin (CORS), so a web page can use it.
* Problems may read files (backgrounds, fonts) only with `--allow-files`. Anyone who can
  reach the server can then see the images, drawings and fonts of the machine. Relative
  paths resolve against the server's working directory.
* A request from a web page (one with an `Origin` header) never reads files: any page in
  your browser can reach the server.
* `--workers` problems are solved at the same time (default: the number of CPUs). Further
  requests wait for their turn. One whose client has given up is not solved.
* A client has three minutes to send a request, and three to take the answer and send the
  next request. Then the server closes the connection.

Every error has the form `{"errors": [{"pointer", "code", "message"}]}`:

| HTTP | `code` | |
|---|---|---|
| 400 | `parse` | the request body is not UTF-8 text |
| 404 | `not_found` | no such path |
| 405 | `not_allowed` | a method the path does not take; the header `Allow` names those it does |
| 408 | `timeout` | the request body did not arrive in time |
| 413 | `limit` | the request body is larger than 64 MiB (`--max-body`) |
| 422 | [those of `/place`](errors.md) | an invalid problem, or a file that cannot be read |
| 500 | `internal` | an error in the engine: please [report it](https://github.com/fabian-beck/label-anything/issues) |

### As a service

* The server has no TLS, no access control and no log of the requests: a reverse proxy adds
  them. Let the proxy wait as long as your longest solve and take bodies as large as your
  largest problem (nginx: `proxy_read_timeout` and `client_max_body_size`, by default 60 s
  and 1 MB).
* SIGTERM and Ctrl-C end it with exit code 0. It first answers the requests in progress, for
  8 seconds at most; a second signal ends it at once. It exits with 2 if it cannot start,
  such as when the port is in use.
* It writes only to stderr: the first line, and errors.
* Reading a problem takes up to 100 times its size in memory. Allow the service
  `--workers` × `--max-body` × 100: 3.2 GB in the unit below. The pixels of an image can take
  far more, up to 2.5 GB for a PNG of 90 kB: check the images of strangers before you pass
  them on.
* It keeps the memory of the largest problems for later ones. With `MIMALLOC_PURGE_DELAY=10`
  in its environment, it returns memory to the system 10 ms after use.

A unit for systemd that runs it as a user of its own:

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

`label-anything-ts` (npm `@label-anything/cli`) runs `place`, `validate` and `render` on the
TypeScript engine. It takes the same options as `label-anything` and returns the same exit
codes. What differs:

* It has no CSV input, PNG output or server.
* `--engine wasm` solves with the Rust engine as WebAssembly (`@label-anything/wasm`, if it
  is installed). JPEG and WebP images need it; the TypeScript engine reads PNG here.
  `--no-clock` does not work with it.
* `--time` needs a number 2.5 times as large for the same result
  ([the time budget](placement.md#the-time-budget-is-a-budget-of-steps)).

```sh
--8<-- "examples/tutorials/cli/ts-cli.sh:ts"
```

Until the npm package is published, pack it with its siblings as for
[JavaScript](../getting-started/javascript.md#install), adding `-w @label-anything/cli`,
and `npm install -g` the tarballs.
