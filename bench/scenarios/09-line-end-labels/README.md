# 09 — Line chart end labels

**What.** Multi-series line charts labeled at the series ends instead of with a legend.

**Why.** End values crowd, so labels need slider positions, leaders or stacking in the
margin, while the lines are costly obstacles that labels should not cover.

**Data.** vega-datasets: unemployment by industry (U.S. BLS), stock prices and Gapminder
life expectancy ([LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): `unemployment-14-vector` (quick), `stocks-5-svg`,
`life-62-boundary` (`boundary` model on the right).

**Run** (from the repository root): `python -m bench.scenarios fetch 09 && python -m
bench.scenarios build 09`, then `python bench/run.py --suite full --scenario 09`.
