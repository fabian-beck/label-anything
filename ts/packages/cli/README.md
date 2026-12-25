# @label-anything/cli

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

The command line of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams, on its TypeScript engine. It needs
Node.js 18 or later. The binary is `label-anything-ts`:

```sh
npm install -g @label-anything/cli

label-anything-ts place problem.json -o result.json --debug-svg overlay.svg
label-anything-ts validate problem.json
label-anything-ts render problem.json result.json -o overlay.svg
```

It has the options and exit codes of the Rust command line `label-anything`, without the
CSV input, PNG output and HTTP server. `--engine wasm` solves with
`@label-anything/wasm`, if that package is installed. All commands and options: [Command
line and
HTTP](https://fabian-beck.github.io/label-anything/reference/cli/#the-typescript-cli).

MIT License.
