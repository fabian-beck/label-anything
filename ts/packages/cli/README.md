# @label-anything/cli

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

`label-anything-ts`: the command line of the [Label Anything](https://fabian-beck.github.io/label-anything/) label placement
engine on its pure TypeScript implementation (`@label-anything/core`), for Node ≥ 18.

```sh
npm install -g @label-anything/cli

label-anything-ts place problem.json -o result.json --debug-svg overlay.svg
label-anything-ts validate problem.json
label-anything-ts render problem.json result.json -o overlay.svg
```

It has the options and exit codes of the Rust command line `label-anything`, without its
CSV input, PNG output and HTTP server. `--engine wasm` solves with `@label-anything/wasm`
when that package is installed. The commands and their options:
[Command line and HTTP](https://fabian-beck.github.io/label-anything/reference/cli/#the-typescript-cli).

MIT License.
