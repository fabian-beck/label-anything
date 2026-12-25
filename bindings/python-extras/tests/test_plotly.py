"""label_points for Plotly: annotations and leader shapes."""

from __future__ import annotations

import datetime as dt
import math
import warnings
from typing import Any, List, Tuple

import pytest

np = pytest.importorskip("numpy")
go = pytest.importorskip("plotly.graph_objects")
from plotly.subplots import make_subplots  # noqa: E402

import label_anything as la  # noqa: E402
from label_anything_extras.plotly import PlotlyLabels, label_lines, label_points  # noqa: E402


def data(n: int = 60, seed: int = 2) -> Tuple[Any, Any]:
    rng = np.random.default_rng(seed)
    x = rng.normal(size=n)
    return x, x + rng.normal(scale=0.4, size=n)


def to_px(fig: Any, ax: str, v: float, log: bool = False) -> float:
    """Plot-area pixel of a value on axis ``xaxis``/``yaxis`` (y measured upwards)."""
    a = fig.layout[ax]
    r0, r1 = a.range
    return ((math.log10(v) if log else v) - r0) / (r1 - r0)


def test_annotations_and_layout() -> None:
    x, y = data()
    fig = go.Figure(go.Scatter(x=x, y=y, mode="markers"))
    out = label_points(fig, x, y, [f"p{i}" for i in range(60)], priority=la.Priority.outlierness(), max_labels=12)
    assert isinstance(out, PlotlyLabels)
    res = out.result
    assert res.stats["hard_violations"] == 0
    assert len(out.annotations) == len(res.placed) == 12
    assert fig.layout.width == 700 and fig.layout.height == 450
    assert fig.layout.xaxis.range is not None and fig.layout.xaxis.autorange is False
    assert len(fig.layout.annotations) == 12
    by_id = {p.id: p for p in res.placed}
    for ann in out.annotations:
        assert ann["xref"] == "x" and ann["yref"] == "y" and ann["showarrow"] is False
        p = next(q for q in res.placed if q.lines[0] == ann["text"])
        i = int(p.id)
        # the annotation centre is the box centre: back to plot-area fractions
        fx = to_px(fig, "xaxis", ann["x"])
        fy = to_px(fig, "yaxis", ann["y"])
        cw, ch = res.problem["canvas"]["width"], res.problem["canvas"]["height"]
        assert fx * cw == pytest.approx(p.box.cx, abs=1e-6)
        assert (1 - fy) * ch == pytest.approx(p.box.cy, abs=1e-6)
        # and the label sits next to its point
        px, py = to_px(fig, "xaxis", x[i]) * cw, (1 - to_px(fig, "yaxis", y[i])) * ch
        assert math.hypot(px - p.box.cx, py - p.box.cy) < 40
        assert i in {int(k) for k in by_id}


def test_leader_shapes_and_log_axes() -> None:
    x, y = data(40)
    xs = 10 ** (x + 2)
    fig = go.Figure(go.Scatter(x=xs, y=y, mode="markers"))
    fig.update_xaxes(type="log")
    out = label_points(fig, xs, y, [f"L{i}" for i in range(40)], models=["distant"], leaders="straight", max_labels=6)
    assert out.shapes and len(out.shapes) >= len([p for p in out.result.placed if p.leader])
    r0, r1 = fig.layout.xaxis.range
    for ann in out.annotations:
        assert r0 <= ann["x"] <= r1  # annotations: log10 units on log axes
    for s in out.shapes:
        assert s["type"] == "path" and s["path"].startswith("M ")
        xs_path = [float(tok.split(",")[0]) for tok in s["path"].replace("M ", "").split(" L ")]
        for v in xs_path:  # shapes: data units
            assert 10**r0 <= v <= 10**r1
    assert len(fig.layout.shapes) == len(out.shapes)


def test_other_traces_are_obstacles() -> None:
    x, y = data(30)
    bx, by = data(300, seed=9)
    fig = go.Figure([go.Scatter(x=bx, y=by, mode="markers", marker={"size": 4}), go.Scatter(x=x, y=y, mode="markers"), go.Scatter(x=[-2, 2], y=[-2, 2], mode="lines")])
    fig.update_layout(showlegend=False)
    out = label_points(fig, x, y, [f"a{i}" for i in range(30)], add=False)
    layers = {layer["class"]: layer for layer in out.result.problem["obstacles"]["vector"]}
    assert len(layers["points"]["points"]) == 300 and layers["points"]["r"] == 2.0
    assert "lines" in layers
    assert not fig.layout.annotations


def test_subplots() -> None:
    x, y = data(20)
    fig = make_subplots(rows=1, cols=2).update_layout(showlegend=False)
    fig.add_trace(go.Scatter(x=x, y=y, mode="markers"), row=1, col=1)
    fig.add_trace(go.Scatter(x=x, y=-y, mode="markers"), row=1, col=2)
    out = label_points(fig, x, -y, [f"b{i}" for i in range(20)], row=1, col=2)
    assert all(a["xref"] == "x2" and a["yref"] == "y2" for a in out.annotations)
    dom = fig.layout.xaxis2.domain
    assert out.result.problem["canvas"]["width"] == pytest.approx((dom[1] - dom[0]) * (700 - 160))


def test_marker_sizes_per_point() -> None:
    pd = pytest.importorskip("pandas")
    x, y = data(5)
    sizes = [6.0, 10.0, 14.0, 18.0, 22.0]
    for ms in [sizes, np.array(sizes), pd.Series(sizes, index=[7, 8, 9, 10, 11])]:
        out = label_points(go.Figure(go.Scatter(x=x, y=y, mode="markers")), x, y, list("abcde"), marker_size=ms)
        assert [it["anchor"]["mark"]["r"] for it in out.result.problem["items"]] == [s / 2 for s in sizes]
    with pytest.raises(ValueError, match="marker_size has 2 values but there are 5 points"):
        label_points(go.Figure(), x, y, list("abcde"), marker_size=[6, 8])


def test_ids_one_per_point() -> None:
    x, y = data(5)
    x[2] = np.nan  # skipped: the other points keep their ids
    out = label_points(go.Figure(), x, y, list("abcde"), ids=["p0", "p1", "p2", "p3", "p4"])
    assert [it["id"] for it in out.result.problem["items"]] == ["p0", "p1", "p3", "p4"]
    with pytest.raises(ValueError, match="ids must have one entry per point"):
        label_points(go.Figure(), x, y, list("abcde"), ids=["p0", "p1"])


def test_a_priority_lets_important_labels_cover_minor_dots() -> None:
    x, y = data(5)
    fig = go.Figure(go.Scatter(x=x, y=y, mode="markers"))
    avoid = label_points(fig, x, y, list("abcde"), priority=[5, 4, 3, 2, 1]).result.problem["avoid"]
    assert avoid == {"label": {"lower_items": 10}, "leader": {"lower_items": 2.5}}
    own = label_points(go.Figure(), x, y, list("abcde"), priority=[5, 4, 3, 2, 1], avoid={"points": 0.5})
    assert own.result.problem["avoid"]["label"] == {"lower_items": 10, "points": 0.5}
    assert "avoid" not in label_points(go.Figure(), x, y, list("abcde")).result.problem


def test_annotation_font_is_merged() -> None:
    x, y = data(10)
    out = label_points(go.Figure(), x, y, list("abcdefghij"), font_size=14, annotation_kw={"font": {"color": "red"}})
    assert all(a["font"] == {"color": "red", "size": 14} for a in out.annotations)
    with pytest.raises(TypeError, match="font size 20 differs"):
        label_points(go.Figure(), x, y, list("abcdefghij"), font_size=14, annotation_kw={"font": {"size": 20}})


def anchors(out: PlotlyLabels) -> List[Tuple[float, float]]:
    """Where the points are in the plot area, as shares of its width and height."""
    canvas = out.result.problem["canvas"]
    points = [it["anchor"] for it in out.result.problem["items"]]
    return [(p["x"] / canvas["width"], 1 - p["y"] / canvas["height"]) for p in points]


def shown_range(fig: Any, axis: str) -> List[float]:
    return [round(v, 6) for v in fig.layout[axis].range]


DAYS = ["2024-01-01", "2024-01-06", "2024-01-11"]


@pytest.mark.parametrize("days", [
    DAYS, np.array(DAYS, dtype="datetime64[ns]"), [dt.date.fromisoformat(d) for d in DAYS],
    [dt.datetime.fromisoformat(d + "T00:00:00+05:00") for d in DAYS],  # plotly.js leaves out the time zone
], ids=["text", "numpy", "date", "zone"])
def test_date_axes(days: Any) -> None:
    fig = go.Figure(go.Scatter(x=days, y=[1, 2, 3], mode="markers"))
    out = label_points(fig, days, [1, 2, 3], ["a", "b", "c"], models=["distant"], leaders="straight")
    assert [x for x, _ in anchors(out)] == pytest.approx([0.06 / 1.12, 0.5, 1.06 / 1.12])
    assert fig.layout.xaxis.type == "date"
    assert list(fig.layout.xaxis.range) == ["2023-12-31 09:36:00", "2024-01-11 14:24:00"]
    assert all("2023-12-31" <= a["x"] < "2024-01-12" for a in out.annotations)
    path = out.shapes[0]["path"].split(" ")  # in a path, "T" is a command and " " ends a value
    assert path[1].startswith("2024-01-01_0")


def test_an_axis_has_the_type_that_plotly_infers() -> None:
    xy = [1, 2, 3], ["a", "b", "c"]
    hidden = go.Scatter(x=["Mali", "Peru"], y=[1, 2], visible=False)
    assert label_points(go.Figure([hidden, go.Scatter(x=DAYS, y=[1, 2, 3])]), DAYS, *xy).result.placed
    assert label_points(go.Figure(), DAYS, *xy).result.placed
    counts = go.Figure(go.Histogram2d(x=DAYS, y=[1, 2, 3])).update_layout(xaxis_range=DAYS[::2], yaxis_range=[0, 4])
    assert label_points(counts, DAYS, *xy).result.placed
    for x in (["Mali", "Peru", "Iran"], ["2019", "2020", "2021"]):  # the template takes digits for text
        with pytest.raises(ValueError, match="xaxis: only linear, log and date axes are supported"):
            label_points(go.Figure(go.Scatter(x=x, y=[1, 2, 3])), x, *xy)
    with pytest.raises(ValueError, match="type 'category'"):  # a box stands at its name
        label_points(go.Figure(go.Box(y=[1, 2, 3], name="Mali")), [0, 0, 0], *xy)
    with pytest.raises(ValueError, match="x: 'Mali' is not a number"):
        label_points(go.Figure(go.Scatter(x=[1, 2], y=[1, 2])), ["Mali", 1, 2], *xy)
    fig = go.Figure(go.Scatter(x=DAYS, y=[1, 2, 3])).update_xaxes(rangebreaks=[{"bounds": ["sat", "mon"]}])
    with pytest.raises(ValueError, match="rangebreaks"):
        label_points(fig, DAYS, *xy)


def test_axes_that_match_get_one_range() -> None:
    fig = make_subplots(rows=1, cols=2, shared_yaxes=True)
    fig.add_scatter(x=[1, 2], y=[0, 50], mode="markers", row=1, col=1)
    fig.add_scatter(x=[1, 2], y=[60, 100], mode="markers", row=1, col=2)
    fig.update_layout(showlegend=False)
    first = label_points(fig, [1, 2], [0, 50], ["a", "b"], row=1, col=1)
    assert shown_range(fig, "yaxis") == shown_range(fig, "yaxis2") == [-6, 106]
    second = label_points(fig, [1, 2], [60, 100], ["c", "d"], row=1, col=2)
    assert [y for _, y in anchors(first) + anchors(second)] == pytest.approx([6 / 112, 0.5, 66 / 112, 106 / 112])


@pytest.mark.parametrize("layout, x_range, y_range, size", [  # what Chromium shows
    ({"yaxis_scaleanchor": "x"}, [-1, 11], [-2.5, 3.5], (540, 270)),
    ({"yaxis_scaleanchor": "x", "yaxis_scaleratio": 2}, [-1, 11], [-1, 2], (540, 270)),
    ({"yaxis_scaleanchor": "x", "yaxis_constraintoward": "bottom"}, [-1, 11], [0, 6], (540, 270)),
    ({"yaxis_scaleanchor": "x", "yaxis_range": [0, 30], "xaxis_constrain": "domain"}, [-1, 11], [0, 30], (108, 270)),
], ids=["equal", "ratio", "toward", "domain"])
def test_scaleanchor(layout: Any, x_range: Any, y_range: Any, size: Any) -> None:
    fig = go.Figure(go.Scatter(x=[0, 10], y=[0, 1], mode="markers"))
    fig.update_layout(**{"xaxis_range": [-1, 11], "yaxis_range": [0, 1], **layout})
    canvas = label_points(fig, [0, 10], [0, 1], ["a", "b"]).result.problem["canvas"]
    assert (shown_range(fig, "xaxis"), shown_range(fig, "yaxis")) == (x_range, y_range)
    assert (canvas["width"], canvas["height"]) == pytest.approx(size)


def test_the_secondary_axis_has_the_height_of_its_panel() -> None:
    fig = make_subplots(rows=2, cols=1, specs=[[{"secondary_y": True}], [{}]])
    fig.add_scatter(x=[1, 2], y=[1, 2], row=1, col=1)
    fig.add_scatter(x=[1, 2], y=[10, 20], row=1, col=1, secondary_y=True)
    out = label_points(fig.update_layout(showlegend=False), [1, 2], [10, 20], ["a", "b"], yref="y2")
    assert out.result.problem["canvas"]["height"] == pytest.approx(270 * 0.425)


def test_the_range_shows_what_plotly_would() -> None:
    def y_range(trace: Any, **layout: Any) -> List[float]:
        fig = go.Figure(trace).update_layout(**layout)
        label_points(fig, [1, 2], [50, 100], ["a", "b"])
        return shown_range(fig, "yaxis")

    dots = go.Scatter(x=[1, 2], y=[50, 100], mode="markers")
    assert y_range(dots) == [47, 103]
    assert y_range(dots, yaxis_rangemode="tozero") == [0, 106]
    assert y_range(dots, yaxis_range=[0, None]) == [0, 103]
    assert y_range(go.Scatter(x=[1, 2], y=[50, 100], fill="tozeroy")) == [0, 106]
    assert y_range(dots, shapes=[{"type": "line", "xref": "paper", "x0": 0, "x1": 1, "y0": 150, "y1": 150}]) == [44, 156]
    assert y_range(go.Scatter(x=[1, 2], y=[2, 100], mode="markers"), yaxis_rangemode="nonnegative")[0] == 0


def test_a_range_that_cannot_be_worked_out_must_be_set() -> None:
    bars = go.Bar(x=[1, 2], y=[50, 100])
    with pytest.raises(ValueError, match=r"bar traces.*xaxis_range=\[low, high\], yaxis_range=\[low, high\]"):
        label_points(go.Figure(bars), [1, 2], [50, 100], ["a", "b"])
    fig = go.Figure(bars).update_layout(xaxis_range=[0, 3], yaxis_range=[0, 120])
    label_points(fig, [1, 2], [50, 100], ["a", "b"])
    assert shown_range(fig, "yaxis") == [0, 120]
    with pytest.raises(ValueError, match="yaxis: .* error bars"):
        label_points(go.Figure(go.Scatter(x=[1, 2], y=[50, 100], error_y={"array": [9, 9]})), [1], [50], ["a"])
    with pytest.raises(ValueError, match="stacked traces"):
        label_lines(go.Figure(go.Scatter(x=[1, 2], y=[50, 100], stackgroup="a", name="a")))


def test_annotations_and_lines_of_shapes_are_obstacles() -> None:
    x, y = data(60, seed=6)
    fig = go.Figure(go.Scatter(x=x, y=y, mode="markers"))
    first = label_points(fig, x[:30], y[:30], [f"case {i}" for i in range(30)])
    second = label_points(fig, x[30:], y[30:], [f"control {i}" for i in range(30)])
    for p in first.result.placed:
        for q in second.result.placed:
            assert min(p.box.x1, q.box.x1) <= max(p.box.x, q.box.x) or min(p.box.y1, q.box.y1) <= max(p.box.y, q.box.y)
    fig = go.Figure(go.Scatter(x=[0, 10], y=[0, 10], mode="markers"))
    fig.update_layout(xaxis_range=[0, 10], yaxis_range=[0, 10])
    fig.add_vline(x=5, annotation_text="cut")                             # its text: right of it, at the top
    fig.add_annotation(x=5, y=5, text="peak", ax=100, ay=-50)             # the text: at the tail of the arrow
    fig.add_annotation(x=1, y=0, xref="paper", yref="paper", text="n = 9", showarrow=False)  # in the corner
    fig.add_annotation(x=5, y=5, xref="x2", text="on another panel")
    layers = label_points(fig, [0, 10], [0, 10], ["a", "b"]).result.problem["obstacles"]["vector"]
    texts, = [layer["polygons"] for layer in layers if layer["class"] == "text"]
    boxes = [[min(c) for c in zip(*t)] + [max(c) for c in zip(*t)] for t in texts]
    assert len(boxes) == 3
    assert boxes[0][:2] == pytest.approx([270, 0])
    assert [(boxes[1][0] + boxes[1][2]) / 2, (boxes[1][1] + boxes[1][3]) / 2] == pytest.approx([370, 85])
    assert boxes[2][2:] == pytest.approx([540, 270])
    assert [(270, 270), (270, 0)] in [layer["polylines"][0] for layer in layers if layer["class"] == "lines"]


def test_bubbles_have_their_size() -> None:
    marker = {"size": [10, 20, 40, 80], "sizemode": "area", "sizeref": 0.1, "sizemin": 9}
    fig = go.Figure(go.Scatter(x=[0, 1, 2, 3], y=[0, 1, 2, 3], mode="markers", marker=marker))
    problem = label_points(fig, [0, 3], [0, 3], ["a", "d"]).result.problem
    assert [it["anchor"]["mark"]["r"] for it in problem["items"]] == pytest.approx([9, 20])
    assert [r for _, _, r in problem["obstacles"]["vector"][0]["circles"]] == pytest.approx([10, 200**0.5])


def test_markup_is_measured_as_shown() -> None:
    names = ["<i>TP53</i>", "TP53", "CO<sub>2</sub>", "R&amp;D", "two<br>lines", "a\n<b>b</b>"]
    out = label_points(go.Figure(), range(6), [0, 1, 0, 1, 0, 1], names)
    boxes = [p.box for p in out.result.placements]
    assert boxes[0].w == pytest.approx(boxes[1].w) and boxes[0].h == pytest.approx(boxes[1].h)
    assert boxes[2].w < boxes[1].w and boxes[2].h > boxes[1].h and boxes[3].w < boxes[1].w and boxes[4].h > 2 * boxes[1].h
    assert [a["text"] for a in out.annotations] == [*names[:5], "a<br><b>b</b>"]


def test_points_without_a_name_have_no_label() -> None:
    pd = pytest.importorskip("pandas")
    out = label_points(go.Figure(), [0, 1, 2, 3], [0, 1, 0, 1], ["a", None, pd.NA, "<b> </b>"])
    assert [a["text"] for a in out.annotations] == ["a"]
    assert [p.reason for p in out.result.placements] == [None, "no_label", "no_label", "no_label"]
    lines = go.Figure([go.Scatter(x=[0, 1], y=[k, k], name="x", mode="lines") for k in range(2)])
    lines.update_layout(showlegend=False)
    assert [a["text"] for a in label_lines(lines, labels=[pd.NA, "b"]).annotations] == ["b"]


def test_warnings_of_the_engine_are_passed_on() -> None:
    with pytest.warns(UserWarning, match="population") as caught:
        label_points(go.Figure(), [0, 1], [0, 1], ["a", "b"], priority="population")
    assert caught[0].filename == __file__


def test_a_legend_that_moves_the_plot_area_is_warned_of() -> None:
    def fig(name: str, **layout: Any) -> Any:
        traces = [go.Scatter(x=[0, 1], y=[0, 1], mode="markers", name=n) for n in (name, "b")]
        return go.Figure(traces).update_layout(**layout)

    with pytest.warns(UserWarning, match=r"margin_r=210\)"):  # Chromium: 183 px
        label_points(fig("Countries of the world"), [0, 1], [0, 1], ["p", "q"])
    with pytest.warns(UserWarning, match=r"margin_r=280\)"):  # Chromium: 248 px
        label_points(fig("Countries of the world", legend_x=1.2), [0, 1], [0, 1], ["p", "q"])
    one = go.Scatter(x=[0, 1], y=[0, 1], name="Countries of the world")
    heatmap = go.Heatmap(z=[[0, 1], [1, 0]], showscale=False)  # has no entry, so there is no legend
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        for quiet in (
            fig("a"), fig("Countries of the world", margin_r=200), fig("Countries of the world", showlegend=False),
            fig("Countries of the world", legend_orientation="h"), fig("Countries of the world", legend_x=0),
            go.Figure([heatmap, one]).update_layout(xaxis_range=[0, 1], yaxis_range=[0, 1]),
        ):
            label_points(quiet, [0, 1], [0, 1], ["p", "q"])


def test_leaders_keep_small_values() -> None:
    p = [1e-12, 1e-20, 1e-30]
    fig = go.Figure(go.Scatter(x=[1, 2, 3], y=p, mode="markers")).update_yaxes(type="log")
    out = label_points(fig, [1, 2, 3], p, ["a", "b", "c"], models=["distant"], leaders="straight")
    ends = [float(s["path"].split(" ")[1].split(",")[1]) for s in out.shapes]
    assert [math.log10(v) for v in ends] == pytest.approx([-12, -20, -30], abs=0.5)


def test_label_lines_labels_line_traces_along_them() -> None:
    xs = list(range(50))
    fig = go.Figure(layout={"showlegend": False})
    fig.add_scatter(x=xs, y=[0.2 * v for v in xs], mode="lines", name="rising", line={"color": "#1f77b4", "width": 3})
    fig.add_scatter(x=xs, y=[8 - 0.1 * v for v in xs], mode="lines", name="falling")
    fig.add_scatter(x=[5, 10], y=[1, 2], mode="markers", name="points")   # no line: not labeled
    fig.add_scatter(x=xs, y=[4.0] * 50, mode="lines")                       # no name: not labeled
    out = label_lines(fig)
    assert isinstance(out, PlotlyLabels)
    items = out.result.problem["items"]
    assert [it["anchor"]["type"] for it in items] == ["line", "line"]
    assert [it["label"]["text"] for it in items] == ["rising", "falling"]
    assert items[0]["anchor"]["width"] == 3 and items[1]["anchor"]["width"] == 2
    assert out.result.stats["placed"] == 2
    rising, falling = out.annotations
    # up to the right on screen is counter-clockwise: a negative angle, as Plotly counts
    assert rising["textangle"] < 0 < falling["textangle"]
    assert rising["textangle"] == pytest.approx(out.result.placements[0].rotation)
    assert rising["font"]["color"] == "#1f77b4" and falling["font"]["color"] == "#EF553B"
    assert len(fig.layout.annotations) == 2
    # the label stands beside its line: near it, at the x of its annotation
    assert abs(rising["y"] - 0.2 * rising["x"]) < 1.5


def test_label_lines_takes_traces_labels_and_options() -> None:
    xs = list(range(20))
    fig = go.Figure()
    fig.add_scatter(x=xs, y=xs, mode="lines", name="a")
    fig.add_scatter(x=xs, y=[19 - v for v in xs], mode="lines+markers", name="b")
    out = label_lines(fig, [1], ["the second"], add=False, rotation=0, annotation_kw={"font": {"color": "red"}})
    assert [a["text"] for a in out.annotations] == ["the second"]
    assert "textangle" not in out.annotations[0] and out.annotations[0]["font"]["color"] == "red"
    assert not fig.layout.annotations
    with pytest.raises(ValueError, match="one entry per trace"):
        label_lines(fig, [0, 1], ["only one"])
    assert label_lines(fig, []).annotations == []


def test_label_lines_takes_the_colour_that_plotly_gives_the_line() -> None:
    xs = list(range(20))
    fig = go.Figure(layout={"colorway": ["#111111", "#222222", "#333333"], "showlegend": False})
    for k, kw in enumerate([{"line": {"color": "red"}}, {}, {"visible": False}, {"marker": {"color": "green"}}, {}]):
        fig.add_scatter(x=xs, y=[k] * 20, mode="lines", name=f"line {k}", **kw)
    colors = {a["text"]: a["font"]["color"] for a in label_lines(fig).annotations}
    # a trace with its own colour takes a place in the colorway, a hidden one does not
    assert colors == {"line 0": "red", "line 1": "#222222", "line 3": "green", "line 4": "#111111"}


def test_label_lines_follows_the_line_as_drawn() -> None:
    fig = go.Figure(layout={"showlegend": False, "xaxis_range": [0, 10], "yaxis_range": [0, 10]})
    fig.add_scatter(x=[0, 5, 10], y=[2, 4, 4], line_shape="hv", name="steps")
    fig.add_scatter(y=[None, 9, 8, None, 7, 6, 5], name="gap")  # x: 0, 1, 2, ...
    items = label_lines(fig, regions=[None, "R"], vector=[{"region": "R", "rects": [[0, 0, 9, 9]]}]).result.problem["items"]
    steps, gap = [[(round(x / 54, 6), round(10 - y / 27, 6)) for x, y in it["anchor"]["points"]] for it in items]
    assert steps == [(0, 2), (5, 2), (5, 4), (10, 4), (10, 4)]
    assert gap == [(4, 7), (5, 6), (6, 5)]
    assert [it.get("region") for it in items] == [None, "R"]
