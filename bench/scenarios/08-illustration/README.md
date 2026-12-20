# 08 — Technical and anatomical illustrations

**What.** Callout labeling of photographs: an astronaut portrait, a fundus photograph of the
retina and a Falcon 9 launch pad.

**Why.** Labeled features are regions (`area` anchors, one with a hole), every pixel of a
photograph is ink, and the classic layout puts labels in the margins with elbow leaders
(`boundary` model, preset `illustration`).

**Data.** The sample images of the scikit-image 0.26.0 sdist (NASA and SpaceX public
domain, retina CC0) and hand-made polygons in `polygons.json` (CC0, committed;
[LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): `astronaut-boundary` (quick), `retina-boundary`,
`rocket-distant` (distant labels with straight leaders).

**Run** (from the repository root): `python -m bench.scenarios fetch 08 && python -m
bench.scenarios build 08`, then `python bench/run.py --suite full --scenario 08`.
