<h1>
  <a href="https://fabian-beck.github.io/label-anything/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-lockup-dark.svg">
      <img src="docs/assets/logo-lockup.svg" alt="Label Anything" width="360">
    </picture>
  </a>
</h1>

**[Website](https://fabian-beck.github.io/label-anything/)** ·
[Playground](https://fabian-beck.github.io/label-anything/playground/) ·
[Gallery](https://fabian-beck.github.io/label-anything/gallery/) ·
[Get started](https://fabian-beck.github.io/label-anything/getting-started/) ·
[Tutorials](https://fabian-beck.github.io/label-anything/tutorials/)

> [!WARNING]
> **Experimental, developed by AI.** Label Anything is under active development, not
> production-ready software. It is written mostly by an AI coding assistant (Claude Code)
> with limited human oversight, code and documentation alike. Expect mistakes, and check
> the results that matter to you. The problem format, the APIs and the placements can
> change without deprecation. Try it and report what you find.

**Label placement for charts, maps and diagrams, from any language.** Give Label Anything
your points, shapes and lines, their labels, and what must stay visible. It places the
labels without overlaps, draws leader lines where needed, and says why any label had to go.

<img src="docs/assets/figures/economies.svg" width="720" alt="The world's economies as a bubble chart, labeled by Label Anything">

## Five lines

```python
import label_anything as la
res = la.place(anchors=[(120, 80), (130, 85), (400, 300)], labels=["Alpha", "Beta", "Gamma"],
               canvas=(800, 600))
for p in res.placements:
    print(p.id, p.box, p.leader)
```

The same works from JavaScript and TypeScript, Java, Rust, C, Go and the command line. A
Rust core and a pure TypeScript port give the same placements.

## Install

The packages are not on the registries yet. Build the one for your language from this
repository, as [Get started](https://fabian-beck.github.io/label-anything/getting-started/)
describes.

## Documentation

The website has [tutorials](https://fabian-beck.github.io/label-anything/tutorials/), the
[reference](https://fabian-beck.github.io/label-anything/reference/), a
[comparison](https://fabian-beck.github.io/label-anything/comparison/) with other
labeling tools, and an interactive explanation of
[how it works](https://fabian-beck.github.io/label-anything/playground/explain.html).

Label Anything places labels in graphics. It is not a tool for labeling data, and it is
unrelated to the few-shot segmentation model of the same name
([De Marinis et al., ECAI 2025](https://doi.org/10.3233/FAIA251289)).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). The design decisions are in
[`docs/adr/`](docs/adr/README.md), the test suite and the comparison in
[`bench/`](bench/README.md).

## License

MIT (see `LICENSE`). The bundled font is under the SIL Open Font License 1.1 (see `NOTICE`
and `fonts/OFL.txt`). Please cite the methods Label Anything builds on (`CITATION.cff`).
