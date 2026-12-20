# Tutorials

Each tutorial solves one task. Its code comes from
[`examples/tutorials/`](gh:examples/tutorials), and CI runs every program: what you read is
what runs.

| Tutorial | You learn | Code |
|---|---|---|
| [Label your outliers in 5 lines](outliers.md) | the core loop | Python, JavaScript, Java, C, Go, CLI |
| [Labels over an SVG chart](svg-background.md) | CSS selectors to obstacle classes, marks from SVG elements | JSON, Python |
| [Labels over an image](raster-backgrounds.md) | the ink, alpha, cost, classmap and saliency modes | JSON, Python |
| [Leaders](leaders.md) | distant labels, the five leader styles, stubs, boundary labels | JSON, Python |
| [Priority and omission](priority.md) | what is left out when not everything fits, and why | Python, JSON |
| [Shapes, areas and lines](shapes.md) | true mark shapes, internal labels, areas, labels along lines | JSON, Python |
| [Pan and zoom maps](interactive-maps.md) | stable labels on a moving map, Leaflet and MapLibre | Python, JavaScript |
| [Moving points](moving-points.md) | force layouts and animation, smooth transitions | JavaScript |
| [Node-link diagrams](node-link.md) | nodes, edges and edge labels; Cytoscape, sigma and d3 | JSON, Python, JavaScript |

To run them yourself:

```sh
python3 examples/tutorials/run.py cli --cli rust/target/release/label-anything
python3 examples/tutorials/run.py python          # with label_anything installed
python3 examples/tutorials/run.py js              # after npm ci && npm run build
```
