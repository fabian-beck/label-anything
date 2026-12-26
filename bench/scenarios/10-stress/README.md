# 10 — Stress and scale (synthetic from real)

**What.** Runtime and quality over problem size: 200, 500 and 1,000 airport anchors on the
same world canvas.

**Synthetic data.** Scenario 05's served airports plus 9 copies of each, jittered by
σ = 0.6° (seed 10), make a pool at ten times the real density, still realistically
clustered. A fixed permutation makes each size a prefix of the next, so density grows with
n. Copies keep their original's IATA code. Licenses: scenario 05's
([LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): `n00200` (quick), `n00500`, `n01000`.

**Run** (from the repository root): `python -m bench.scenarios fetch 10 && python -m
bench.scenarios build 10`, then `python bench/run.py --suite full --scenario 10`.
