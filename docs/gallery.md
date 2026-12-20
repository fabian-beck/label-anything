---
title: Gallery
description: Maps, charts, photographs and networks labeled by Label Anything, live in the browser and from the regression suite.
template: live.html
hide:
  - navigation
---

# Gallery

Open data, labeled by the engine. The first three examples are live: the engine runs in
your browser, so hover a label or a mark, and change, zoom or drag what is shown.

<figure markdown data-la-example="europe">
[![The countries, capitals and main rivers of Europe, labeled](assets/figures/europe.svg)](assets/figures/europe.svg)
<figcaption markdown>**A map.** The countries, capitals and main rivers of Europe
(Natural Earth). A country's name stays inside the country where it fits, else it goes out
on a leader into the sea. River names run along their rivers. Pan and zoom: every view is
labeled again, and the labels stay where they can.</figcaption>
</figure>

<figure markdown data-la-example="retina">
[![A fundus photograph with its parts labeled in the margins](assets/figures/retina.svg)](assets/figures/retina.svg)
<figcaption markdown>**A photograph.** The back of an eye (fundus photograph by
M. Häggström, CC0), labeled like an anatomy atlas: names in the margins, each with a leader
to its part. Choose the margins and how the leaders run.</figcaption>
</figure>

<figure markdown data-la-example="modules">
[![The module graph of the library's TypeScript packages, labeled](assets/figures/modules.svg)](assets/figures/modules.svg)
<figcaption markdown>**A diagram.** This library's own TypeScript modules: 112 nodes and
416 imports. The most imported are labeled first, in bold. Labels may cross edges, never
nodes. Drag a node: its edges follow, and the labels make room.</figcaption>
</figure>

The scripts that make these figures are in
[`examples/showcase/`](gh:examples/showcase/make_showcase.py).

## From the test suite

Every release is checked on problems built from open data: maps, charts, photographs and
networks, with labels for points, lines and areas. These are the results of the latest run.

<!-- la:suite run -->

<!-- la:suite gallery -->

### How the results are checked

An independent evaluator checks every result with exact geometry. A release needs no hard
violation in any result. No measure may be more than 2% worse than in the previous
release, unless a design record accepts it. The Rust,
WebAssembly and TypeScript implementations must give the same placements, and the
performance targets must be met. [`bench/README.md`](gh:bench/README.md) has the
scenarios, the measures and the release gates.

<!-- la:suite details -->
