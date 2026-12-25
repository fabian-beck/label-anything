"""label_points for axes-level seaborn plots."""

from __future__ import annotations

from typing import Any, Dict

import pytest

np = pytest.importorskip("numpy")
pd = pytest.importorskip("pandas")
sns = pytest.importorskip("seaborn")
import matplotlib  # noqa: E402

matplotlib.use("Agg")

import label_anything as la  # noqa: E402
from label_anything_extras.seaborn import label_lines, label_points  # noqa: E402


def frame(n: int = 50) -> "pd.DataFrame":
    rng = np.random.default_rng(6)
    return pd.DataFrame(
        {
            "gdp": rng.lognormal(9, 1, n),
            "life": rng.normal(70, 6, n),
            "pop": rng.integers(1, 1000, n),
            "country": [f"Country {i}" for i in range(n)],
        }
    )


def test_columns_by_name() -> None:
    df = frame()
    ax = sns.scatterplot(data=df, x="gdp", y="life")
    ax.set_xscale("log")
    out = label_points(ax, data=df, x="gdp", y="life", label="country", attrs=["pop"], priority=la.Priority.attr("pop"), max_labels=10)
    res = out.result
    assert res.stats["hard_violations"] == 0
    assert len(res.placed) == 10 and len(out.texts) == 10
    assert res.problem["items"][3]["attrs"] == {"pop": int(df["pop"][3])}
    # the highest populations are labeled first
    top = set(df["pop"].nlargest(3).index.astype(str))
    assert top <= {p.id for p in res.placed}


def test_priority_by_column_name() -> None:
    df = frame()
    ax = sns.scatterplot(data=df, x="gdp", y="life")
    out = label_points(ax, data=df, x="gdp", y="life", label="country", priority="pop", max_labels=10)
    # the column becomes an attribute without attrs=["pop"]
    assert out.result.problem["items"][3]["attrs"] == {"pop": int(df["pop"][3])}
    top = set(df["pop"].nlargest(3).index.astype(str))
    assert top <= {p.id for p in out.result.placed}
    both = label_points(ax, data=df, x="gdp", y="life", label="country", attrs=["life"], priority="pop", draw=False)
    assert both.result.problem["items"][0]["attrs"].keys() == {"life", "pop"}


def test_dates_on_the_x_axis() -> None:
    df = pd.DataFrame({"day": pd.date_range("2024-01-01", periods=20, freq="D"), "v": np.arange(20.0), "n": [f"d{i}" for i in range(20)]})
    ax = sns.scatterplot(data=df, x="day", y="v")
    out = label_points(ax, data=df, x="day", y="v", label="n")
    assert len(out.result.placed) > 10


def test_vectors_and_current_axes() -> None:
    df = frame(20)
    sns.regplot(data=df, x="gdp", y="life")
    out = label_points(data=None, x=df["gdp"].to_numpy(), y=df["life"].to_numpy(), label=df["country"])
    assert out.result.stats["placed"] > 0


@pytest.mark.parametrize("plot", ["stripplot", "swarmplot"])
@pytest.mark.parametrize("cat", [0, 1])
def test_labels_go_to_the_dots_of_a_categorical_axis(plot: str, cat: int) -> None:
    rng = np.random.default_rng(3)
    df = pd.DataFrame({"ward": np.repeat([10, 20, 30], 12), "days": rng.integers(3, 30, 36), "id": range(36)})
    x, y = ("days", "ward") if cat else ("ward", "days")
    ax = getattr(sns, plot)(data=df, x=x, y=y, orient="h" if cat else "v", size=4)
    ax.figure.set_size_inches(9, 7)
    rows = df[df.ward > 10].sample(frac=1, random_state=1)
    items = label_points(ax, data=rows, x=x, y=y, label="id", draw=False).result.problem["items"]
    ax.figure.canvas.draw()
    dots = np.vstack([np.asarray(c.get_offsets()) for c in ax.collections])
    left, _, _, top = ax.get_window_extent().extents
    drawn = ax.transData.transform(dots) - (np.floor(left), 0)
    drawn[:, 1] = ax.figure.bbox.height - np.floor(ax.figure.bbox.height - top) - drawn[:, 1]
    gaps = np.array([np.hypot(*(drawn - (it["anchor"]["x"], it["anchor"]["y"])).T) for it in items])
    assert gaps.min(axis=1).max() < 0.01
    mine = gaps.argmin(axis=1)
    assert len(set(mine)) == 24  # a dot for every row, with its ward and its days
    assert np.round(dots[mine, cat]).tolist() == (rows.ward / 10 - 1).tolist()
    assert dots[mine, 1 - cat].tolist() == rows.days.tolist()


def test_missing_values_have_no_label_and_no_place() -> None:
    n = pd.array([1, None, 3, 4], dtype="Int64")
    df = pd.DataFrame({"n": n, "v": [1.0, 2.0, 3.0, 4.0], "name": ["a", "b", None, "d"]})
    ax = sns.scatterplot(data=df, x="n", y="v")
    items = label_points(ax, data=df, x="n", y="v", label="name", draw=False).result.problem["items"]
    assert [(it["id"], it["label"]["text"]) for it in items] == [("0", "a"), ("2", ""), ("3", "d")]


def test_missing_column() -> None:
    df = frame(5)
    ax = sns.scatterplot(data=df, x="gdp", y="life")
    with pytest.raises(KeyError, match="nope"):
        label_points(ax, data=df, x="gdp", y="life", label="nope")


def test_label_lines_replaces_the_legend_of_a_lineplot() -> None:
    import matplotlib.pyplot as plt

    t = np.arange(30)
    df = pd.DataFrame(
        {
            "t": np.tile(t, 3),
            "v": np.concatenate([0.5 * t, 12 - 0.3 * t, 2 * np.sqrt(t)]),
            "series": np.repeat(["north", "south", "east"], 30),
        }
    )
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    sns.lineplot(df, x="t", y="v", hue="series", ax=ax)
    out = label_lines(ax)
    assert [x.get_text() for x in out.texts] == ["north", "south", "east"]
    assert out.result.stats["placed"] == 3
    assert all(p.model == "internal" for p in out.result.placements)
    assert ax.get_legend() is None
    # each label in the colour of its line
    colors = {str(ln.get_color()) for ln in ax.get_lines() if len(ln.get_xdata()) > 1}
    assert {str(x.get_color()) for x in out.texts} == colors
    # chosen lines: the legend stays
    fig2, ax2 = plt.subplots(figsize=(6, 4), dpi=100)
    sns.lineplot(df, x="t", y="v", hue="series", ax=ax2)
    first = [ln for ln in ax2.get_lines() if len(ln.get_xdata()) > 1][0]
    assert [x.get_text() for x in label_lines(ax2, lines=[first], labels=["only this"]).texts] == ["only this"]
    assert ax2.get_legend() is not None


def cases(**kw: Any) -> Any:
    """A line plot of the cases of three countries by year, and its lines."""
    import matplotlib.pyplot as plt

    df = pd.DataFrame({"year": np.tile(np.arange(10), 6), "country": np.repeat(["China", "India", "Japan"] * 2, 10)})
    df["kind"] = np.repeat(["new", "all"], 30)
    df["cases"] = np.repeat([0, 10, 20, 3, 13, 23], 10) + df.year * np.repeat([1, 2, 3, 1, 2, 3], 10)
    _, ax = plt.subplots(figsize=(6, 4), dpi=100)
    sns.lineplot(df if kw.get("style") == "kind" else df[df.kind == "new"], x="year", y="cases", ax=ax, **kw)
    return ax, [ln for ln in ax.get_lines() if len(ln.get_xdata()) > 1]


@pytest.mark.parametrize(
    "how",
    [
        {"style": "country"},
        {"size": "country"},
        {"hue": "country", "palette": ["C0", "C1", "C0"]},
        {"hue": "country", "linewidth": 3, "marker": "o"},
    ],
)
def test_label_lines_tells_lines_apart_by_their_look(how: Dict[str, Any]) -> None:
    ax, lines = cases(**how)
    result = label_lines(ax).result
    items = result.problem["items"]
    assert [it["label"]["text"] for it in items] == ["China", "India", "Japan"]
    ends = [ax.transData.transform((9, ln.get_ydata()[-1]))[1] for ln in lines]  # in the order of the levels
    top = ax.get_window_extent().y1
    assert [it["anchor"]["points"][-1][1] for it in items] == pytest.approx([top - y for y in ends], abs=1)
    assert ax.get_legend() is None


def test_label_lines_keeps_a_legend_that_says_more() -> None:
    ax, _ = cases(hue="country", style="kind")
    assert [t.get_text() for t in label_lines(ax).texts] == ["China", "India", "Japan"]
    assert ax.get_legend() is not None
    ax, _ = cases(hue="country")
    ax.scatter([3], [30], color="k", label="lockdown")
    ax.legend()
    assert len(label_lines(ax).texts) == 3
    assert ax.get_legend() is not None


def test_label_lines_says_when_no_line_has_a_name() -> None:
    ax, _ = cases(hue="country", legend=False)
    with pytest.warns(UserWarning, match="the legend names no line") as seen:
        assert label_lines(ax).texts == []
    assert [w.filename for w in seen] == [__file__]


def test_every_facet_of_a_grid() -> None:
    df = frame(12).assign(region=["north", "south"] * 6)
    grid = sns.relplot(data=df, x="gdp", y="life", col="region")
    outs = []
    grid.map_dataframe(lambda **kw: outs.append(label_points(**kw)), x="gdp", y="life", label="country", color="C3")
    assert [t.get_text() for out in outs for t in out.texts] == [*df["country"][::2], *df["country"][1::2]]
    assert {t.get_color() for t in outs[0].texts} == {"C3"} and outs[1].texts[0].axes is grid.axes.flat[1]
    assert label_points(grid.axes.flat[0], df, x="gdp", y="life", label="country", color="C3", text_kw={"c": "k"}).texts[0].get_color() == "k"
