# 03 — Gapminder bubble chart

**What.** Fertility against life expectancy, bubble area ∝ population; the 40 most populous
countries and 6 outliers of a linear fit are labeled with their names.

**Why.** Item shapes matter: radii vary ≈ 30× (2–60 px), so adjacent positions must touch
the true circles, small bubbles hide behind big ones, and big bubbles should get internal
labels.

**Data.** `gapminder.json` of vega-datasets (Gapminder Foundation, CC BY 4.0;
[LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): `y2005-vector` (quick), `y2005-svg` (with a year
watermark and a legend), `y1955-all-vector` (all 62 countries).

**Run** (from the repository root): `python -m bench.scenarios fetch 03 && python -m
bench.scenarios build 03`, then `python bench/run.py --suite full --scenario 03`.
