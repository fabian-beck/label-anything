# 07 — Node-link diagrams

**What.** Labeled node-link diagrams: the Les Misérables character co-occurrence network
(77 nodes, 254 edges), the imports of the Flare toolkit and the largest connected component
of the Cora citation network (2,485 papers).

**Why.** Labels must avoid nodes and, softly, edges; edges carry labels of their own, along
their lines (`lesmis-edges`); node shapes vary (circles, rounded rectangles that hold their
label, ellipses); leaders are octilinear (preset `graph`).

**Data.** Les Misérables and Flare from vega-datasets; Cora from the `tkipf/pygcn`
repository. That copy of Cora has no paper titles, so labels are paper ids (the last four
digits as an alternative). Cora's data has no explicit license and is never redistributed
([LICENSE.md](LICENSE.md)). The layouts are deterministic force layouts; Cora's takes a few
minutes and is cached in `bench/data/cora/` (`cora.py`).

**Configs** (`build.py` describes them): `lesmis-circles` (quick), `lesmis-edges` (quick),
`lesmis-shapes`, `lesmis-force`, `flare-imports`, `cora-circles`.

**Run** (from the repository root): `python -m bench.scenarios fetch 07 && python -m
bench.scenarios build 07`, then `python bench/run.py --suite full --scenario 07`.
