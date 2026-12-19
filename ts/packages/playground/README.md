# Label Anything playground

The engine running in the browser on six scenes — a world map, a network, a scatterplot,
a line chart, a swarm of moving points and annotated photographs — with every option of
the problem format in a panel. Published with the documentation site at
<https://fabian-beck.github.io/label-anything/playground/>.

`explain.html` (*How it works*) steps through a real solve: the TypeScript engine records
its decisions while it solves (`placeTraced`), and the page replays them — candidates and
their costs, the greedy pass, the ladder, every local-search move, the repairs and the
verification — on four small scenes whose marks can be dragged
([ADR project/solve-traces](../../../docs/adr/project/solve-traces.md)).

## Run it locally

```sh
npm ci && npm run build                          # the packages it bundles (repository root)
npm run build:wasm -w @label-anything/wasm        # optional: the WebAssembly engine
npm run build -w @label-anything/playground       # dist/
node ts/packages/playground/test/server.mjs 8000  # http://127.0.0.1:8000/ (explainer: /explain.html)
```

`npm run dev -w @label-anything/playground` rebuilds on change and serves dist/ on port
8000. Without the WebAssembly build the playground solves with the TypeScript engine only.

The build also makes `dist/hero.js`, the live header of the documentation's home page
(`docs/_overrides/home.html`): the logo, with the name on its label, among random things
(a rubber duck, coffee, the moon, …), solved with `engine-ts.js`. The home page loads it from the playground's directory.

And it makes `dist/showcase.js`, the live examples of the home page: each figure that
`docs/index.md` marks `data-la-example` shows its static picture until the script has
solved the example in the browser (with `engine-ts.js`, when the figure comes near the
viewport), then a drawing takes its place. Hovering a label or a mark makes the item stand
out and names it with its values, also where its label was left out. The bubble chart's
axes and bubble size can be chosen, the map of Europe panned and zoomed, the nodes of the
module graph dragged, the margins and leaders of the photograph chosen. The examples start
from the problems of `examples/showcase`: `economies.ts` and `europe.ts` are ports of
`economies.py` and `europe.py` (the browser test compares what they build with the
committed problems), the graph and the photograph read `modules.json` and `retina.json`,
which the build copies to `dist/data/showcase/`. A change to one of those scripts needs
the same change in its port.

## Tests

* `npx vitest run ts/packages/playground` — every option control writes a problem the
  engine's validator accepts; the merge, path and share-link helpers; the explainer's
  view of a trace agrees with the solver (the free candidates it shows at each greedy pick
  are the solver's count, random access to any step equals the replay) for each scene
  under several option variants; the logo's outline grows its leader out of the label
  wherever the leader leaves it.
* `npm run test:browser -w @label-anything/playground` — builds, then checks in Chromium
  that every scene solves without overlaps, that WebAssembly and TypeScript give identical
  placements, that options and share links take effect, that the world map's labels are
  cut at the border of the view, that none of those in view moves on the map or goes
  while it is panned (some do without the pin) and that most keep their box when it is
  zoomed, that labels keep off the controls
  on the drawing and that clicking the picture adds a label; that every scene of the
  explainer solves, matches the WebAssembly engine, and can be stepped, dragged and
  solved again; and that the home page's header keeps the name where the static logo has
  it, places every label off its text, stays still until someone interacts, and follows
  drags, clicks and shuffles (`test/hero.pw.mjs`); and that each example of the home page
  takes the place of its static picture with that picture's labels, names what is hovered,
  and follows a change of variables, a zoom and a pan (the zoomed map a window in which
  no label moves or goes while it is panned; zoomed, the cities' names stay beside their
  dots and the countries' names inside at their places, and "Whole map" brings the first
  labels back), a dragged node and a choice of margins and leaders
  (`test/showcase.pw.mjs`).
  CI runs both (job `wasm`) and uploads dist/ as the artifact the Pages workflow
  publishes.

## Layout

| Path | |
|---|---|
| `src/app.ts` | state, problem building, the solve loop (cold, warm and settle solves), drawing, pointer handling, share links |
| `src/view.ts` | the playground's own settings (solve scheduling, label transitions, display) and their defaults |
| `src/engines.ts`, `src/worker-*.ts` | the WebAssembly and TypeScript engines in Web Workers (`createWorkerEngine` of `@label-anything/extras`) |
| `src/controls.ts`, `src/ui/` | the option controls (one problem field each) and the Options, Inspect and Code tabs |
| `src/render.ts` | canvas drawing of labels, leaders and the diagnostic overlays |
| `src/scenes/` | one module per scene: data, items, obstacles, simulation, drawing |
| `explain.html`, `explain.css`, `src/explain/` | the explainer: the traced engine's worker, its scenes, the trace's phases and replay (`model.ts`), the explanations (`narrate.ts`), drawing a step (`draw.ts`), the timeline, the page (`app.ts`) |
| `src/hero.ts`, `src/logo.ts` | the live header of the documentation's home page (`dist/hero.js`); the logo's label, its leader grown out of it |
| `src/showcase/` | the live examples of the home page (`dist/showcase.js`): what they share — the drawing, the solve loop, the hover (`stage.ts`) — and one module per example (`economies.ts`, `europe.ts`, `modules.ts`, `retina.ts`) |
| `data/` | derived data, committed (below); `data/modules.json` is generated by `build.mjs` |
| `tools/` | the scripts that derive `data/world.json`, `data/rivers.json` and `data/pictures/` |

## Data

| File | Source | License |
|---|---|---|
| `data/world.json` | Natural Earth 1:50m admin 0 countries with the internationally recognized borders, simplified (`tools/make_world.py`) | public domain |
| `data/rivers.json` | 24 rivers of Europe from Natural Earth's 1:50m rivers and lake centerlines, the pieces of each joined and simplified (`tools/make_rivers.py`); the rivers of the home page's map | public domain |
| `data/pictures/*.jpg` | scikit-image sample images: astronaut (NASA), rocket (SpaceX), retina (M. Häggström) (`tools/make_pictures.py`) | public domain, CC0 |
| `data/pictures/pictures.json` | annotation polygons of `bench/scenarios/08-illustration/polygons.json`, scaled | CC0 1.0 |
| `data/modules.json` (generated) | the import graph of the TypeScript packages of this repository | MIT |

Both scripts read the pinned, checksummed sources of the benchmark
(`bench/common/sources.py`): `bench/.venv/bin/python ts/packages/playground/tools/make_world.py`.
The fonts are the bundled Noto Sans (SIL OFL 1.1); dist/THIRD-PARTY-NOTICES.txt lists the
licenses of the bundled npm packages.
