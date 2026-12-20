# 11 — Interactive stability (pan/zoom, force layout)

**What.** Frame sequences in which the points move: a pan and zoom over scenario 05's
airports, and the force layout of scenario 07's Les Misérables graph while it runs and while
a node is dragged. Every frame is an independent problem; item ids are stable across frames.

**Why.** Interactive maps relabel on every frame, and graph layouts move their nodes; labels
should not jump (displacement, side flips), and zooming in should only add labels (nesting).

**Data.** Scenarios 05 and 07 ([LICENSE.md](LICENSE.md)); the camera path and the force
simulation (`bench/common/forcesim.py`) are synthetic.

**Sequences** (`build.py` describes them): `zoom-pan-1000` (quick), `zoom-pan-3000`,
`force-lesmis` (quick), `drag-lesmis` (quick); each is `<sequence>/f000.json …` with
`sequence.json`, which lists the frames and their step kinds. The runner warm-starts every
frame from the previous result; `bench/eval/stability.py` defines the metrics.

**Run** (from the repository root): `python -m bench.scenarios fetch 11 && python -m
bench.scenarios build 11`, then `python bench/run.py --suite full --scenario 11`. One
sequence: `python -m bench.eval sequence <sequence.json> --results <dir>`.
