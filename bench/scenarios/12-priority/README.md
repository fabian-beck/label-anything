# 12 — Priority and omission showcase

**What.** Far more labels than fit, so that the priority function and the omission mode
decide what is shown: two datasets × three priority types × three omission modes = 18
problems named `<dataset>-<type>-<mode>`.

* datasets: `metrics` (all 1,206 classes of scenario 01) and `airports` (all served airports
  of scenario 05);
* types: `attr` (an attribute), `outlier` (the built-in outlierness) and `coverage` (`attr`
  plus at least one label per package area or country);
* modes: `strict` (no omitted item may have a free position given the more important labels:
  `inversions` must be 0), `prefix` (the placed labels are a prefix of the priority order)
  and `weighted` (the most priority-weighted labels).

Two more problems on scenario 05's Europe map, `europe-attr-strict` and
`europe-attr-prefix`, label the 250 busiest airports among context dots.

**Why.** The evaluator's priority metrics (inversions by the removal test, prefix length,
NDCG@k, coverage satisfaction) show whether each mode keeps its promise.

**Data.** Scenarios 01 and 05 ([LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): quick: `metrics-attr-strict`.

**Run** (from the repository root): `python -m bench.scenarios fetch 12 && python -m
bench.scenarios build 12`, then `python bench/run.py --suite full --scenario 12`.
