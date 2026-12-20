# Tutorials

Each tutorial solves one task, with a picture of the result. The code comes from
[`examples/tutorials/`](gh:examples/tutorials), and CI runs every program.

* [Label your outliers in 5 lines](outliers.md): the basic loop, in Python, JavaScript,
  Java, C, Go and the CLI.
* [Labels over an SVG chart](svg-background.md): keep labels off a chart's text, lines and
  legend.
* [Labels over an image](raster-backgrounds.md): avoid what a PNG, a map or a photo shows.
* [Leaders](leaders.md): put a label away from its point, joined to it by a line.
* [Priority and omission](priority.md): decide which labels are left out when not all fit.
* [Shapes, areas and lines](shapes.md): label bubbles, regions, streets and rivers.
* [Pan and zoom maps](interactive-maps.md): labels that stay put on a moving map.
* [Moving points](moving-points.md): labels for force layouts and animation.
* [Node-link diagrams](node-link.md): label nodes and edges.
* [Debugging](debugging.md): find why a problem is invalid, why a label is missing and
  what the engine saw.

To run them yourself:

```sh
python3 examples/tutorials/run.py cli --cli rust/target/release/label-anything
python3 examples/tutorials/run.py python          # with label_anything installed
python3 examples/tutorials/run.py js              # after npm ci && npm run build
```
