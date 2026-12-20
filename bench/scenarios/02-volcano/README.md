# 02 — Volcano plot

**What.** Volcano plots (x = log2 fold change, y = −log10 p) of public
differential-expression tables; the top-N genes by significance are labeled with their gene
symbols over all other genes.

**Why.** The archetypal "label the significant few among thousands" chart: very dense near
the origin, sparse at the top, short labels, threshold lines that should stay visible. One
config gives its anchors in data units (`transform`, `y_axis: "up"`).

**Data.** A genome-scale table (16,406 human genes; test data of Galaxy's `volcanoplot`
tool) and a small DESeq2 output (nf-core, study SRP254919), both from MIT-licensed
repositories on raw GitHub ([LICENSE.md](LICENSE.md)).

**Configs** (`build.py` describes them): `top20-vector` (quick), `top50-svg`,
`top30-transform`, `nfcore-top20-vector`.

**Run** (from the repository root): `python -m bench.scenarios fetch 02 && python -m
bench.scenarios build 02`, then `python bench/run.py --suite full --scenario 02`.
