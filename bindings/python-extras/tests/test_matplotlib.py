"""label_points for matplotlib (Agg, headless)."""

from __future__ import annotations

import io
import math
import warnings
from typing import Any, List, Tuple

import pytest

np = pytest.importorskip("numpy")
matplotlib = pytest.importorskip("matplotlib")
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.lines import Line2D  # noqa: E402
from matplotlib.text import Text  # noqa: E402

import label_anything as la  # noqa: E402
from label_anything_extras.matplotlib import (  # noqa: E402
    MatplotlibLabels,
    figure_background,
    label_lines,
    label_points,
    svg_classes,
    text_measure,
)


def scatter(n: int = 120, seed: int = 1) -> Tuple[Any, Any, Any, Any]:
    rng = np.random.default_rng(seed)
    x = rng.normal(size=n)
    y = 0.5 * x + rng.normal(scale=0.6, size=n)
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    ax.scatter(x, y, s=16, color="0.5")
    ax.set_title("A scatter plot")
    return fig, ax, x, y


def extents(texts: List[Text], fig: Any) -> List[Any]:
    renderer = fig.canvas.get_renderer()
    return [t.get_window_extent(renderer) for t in texts]


def overlaps(a: Any, b: Any, tol: float = 0.5) -> bool:
    return min(a.x1, b.x1) - max(a.x0, b.x0) > tol and min(a.y1, b.y1) - max(a.y0, b.y0) > tol


def test_label_points_draws_texts_inside_the_axes() -> None:
    fig, ax, x, y = scatter()
    xlim, ylim = ax.get_xlim(), ax.get_ylim()
    names = [f"p{i}" for i in range(len(x))]
    out = label_points(ax, x, y, names, priority=la.Priority.outlierness(k=5), max_labels=20)
    assert isinstance(out, MatplotlibLabels)
    res = out.result
    assert res.stats["hard_violations"] == 0
    assert 0 < len(res.placed) <= 20
    assert len(out.texts) == sum(len(p.lines) for p in res.placed)
    assert all(isinstance(t, Text) for t in out.texts)
    assert {t.get_text() for t in out.texts} == {p.lines[0] for p in res.placed}
    assert out.artists and out.by_id.keys() == {p.id for p in res.placed}
    # the view is frozen
    assert ax.get_xlim() == pytest.approx(xlim) and ax.get_ylim() == pytest.approx(ylim)
    fig.canvas.draw()
    assert ax.get_xlim() == pytest.approx(xlim)
    axes_box = ax.get_window_extent()
    boxes = extents(out.texts, fig)
    for bb in boxes:
        assert bb.x0 >= axes_box.x0 - 1 and bb.x1 <= axes_box.x1 + 1
        assert bb.y0 >= axes_box.y0 - 1 and bb.y1 <= axes_box.y1 + 1
    for i, a in enumerate(boxes):
        for b in boxes[i + 1 :]:
            assert not overlaps(a, b)
    # the title and tick labels are visible again
    assert ax.title.get_visible()
    assert all(t.get_visible() for t in ax.get_xticklabels())


def test_texts_match_the_placed_boxes() -> None:
    fig, ax, x, y = scatter(40)
    out = label_points(ax, x, y, [f"label{i}" for i in range(40)], max_labels=10)
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    height = fig.bbox.height
    axes = ax.get_window_extent(renderer)
    frame_left, frame_top = np.floor(axes.x0), np.floor(height - axes.y1)
    by_text = {t.get_text(): t for t in out.texts}
    for p in out.result.placed:
        assert p.box is not None
        t = by_text[p.lines[0]]
        bb = t.get_window_extent(renderer)
        # display → canvas px of the axes region
        x0, y_top = bb.x0 - frame_left, (height - bb.y1) - frame_top
        assert x0 == pytest.approx(p.box.x + p.text["x_offset"], abs=1.5)
        assert x0 + bb.width <= p.box.x1 + 1.5
        assert y_top >= p.box.y - 1.5 and y_top + bb.height <= p.box.y1 + 1.5


def test_existing_texts_and_legends_are_avoided() -> None:
    fig, ax, x, y = scatter(80)
    note = ax.text(0.0, 0.0, "EXISTING NOTE", fontsize=14, ha="center", va="center")
    ax.plot([], [], label="series")
    leg = ax.legend(loc="upper left")
    out = label_points(ax, x, y, [f"n{i}" for i in range(80)])
    kinds = {layer["class"] for layer in out.result.problem["obstacles"]["vector"]}
    assert {"text", "legend"} <= kinds
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    blocked = [note.get_window_extent(renderer), leg.get_window_extent(renderer)]
    for bb in extents(out.texts, fig):
        for other in blocked:
            assert not overlaps(bb, other, tol=1.0)


def test_every_legend_is_avoided() -> None:
    fig, ax, x, y = scatter(150)
    dots = [Line2D([], [], marker="o", color=c, label=f"group {c}") for c in ("C0", "C1", "C2")]
    legends = [ax.legend(handles=dots, loc=loc) for loc in ("upper left", "upper right", "lower left")]
    for lg in legends[:2]:  # an axes keeps its last legend only
        ax.add_artist(lg)
    legends.append(fig.legend(handles=dots, loc="lower right"))
    legends.pop(1).set_visible(False)
    out = label_points(ax, x, y, [f"n{i}" for i in range(150)], region="figure")
    layer = next(v for v in out.result.problem["obstacles"]["vector"] if v["class"] == "legend")
    assert len(layer["rects"]) == 3
    fig.canvas.draw()
    for lg in legends:
        frame = lg.get_window_extent(fig.canvas.get_renderer())
        assert not any(overlaps(bb, frame) for bb in extents(out.texts, fig))


def test_labels_keep_out_of_insets_colorbars_and_panels() -> None:
    fig, (ax, panel) = plt.subplots(1, 2, figsize=(8, 4), dpi=100)
    rng = np.random.default_rng(2)
    x, y = rng.beta(4, 1.3, 90), rng.uniform(size=90)
    bar = fig.colorbar(ax.scatter(x, y, c=y, s=16), ax=ax)
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    inset = ax.inset_axes([0.1, 0.6, 0.35, 0.35])
    out = label_points(ax, x, y, [f"Site {i}" for i in range(90)], region="figure")
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    for other in (inset, bar.ax, panel):
        frame = other.get_window_extent(renderer)
        assert not any(overlaps(bb, frame) for bb in extents(out.texts, fig))
        for line in out.leaders:  # a leader under another axes would be hidden
            path = line.get_transform().transform_path(line.get_path())
            assert not path.intersects_bbox(frame, filled=False)
    # a point under the inset: no room for its label
    covered = label_points(ax, [0.25], [0.8], ["hidden"], draw=False, include="explanations").result
    assert "axes" in covered.unplaced[0].blocking


def test_axes_behind_the_labeled_ones_are_no_obstacle() -> None:
    fig, ax = plt.subplots(dpi=100)
    fig.add_axes([0, 0, 1, 1], zorder=-1)
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    twin = ax.twinx()
    glass = fig.add_axes([0.2, 0.2, 0.4, 0.4], facecolor="none")
    inset = ax.inset_axes([0.6, 0.6, 0.5, 0.5])  # sticks out of its parent
    hidden = fig.add_axes([0.2, 0.2, 0.2, 0.2])
    hidden.set_visible(False)
    # the inset with its x and y ticks
    assert len(figure_background(ax).axes_rects) == len(figure_background(twin).axes_rects) == 3
    glass.set_visible(False)
    assert figure_background(inset).axes_rects == []
    fig.add_axes([0.8, 0.0, 0.2, 0.2], projection="3d")
    assert len(figure_background(inset).axes_rects) == 4  # with three axes


def test_only_the_texts_drawn_are_obstacles() -> None:
    fig, (ax, off, hidden) = plt.subplots(1, 3, figsize=(9, 3), dpi=100)
    ax.set_xticks([0, 0.5, 1])
    ax.set_yticks([])
    ax.set_xlim(0.1, 0.9)  # without the ticks at 0 and 1
    off.axis("off")
    hidden.set_visible(False)
    ax.annotate("elsewhere", (2, 0.5), (0.5, 0.5))
    assert len(figure_background(ax).text_rects) == 1


def test_an_annotation_is_its_text_and_its_arrow() -> None:
    fig, ax = plt.subplots(dpi=100)
    note = ax.annotate("note", (0.9, 0.1), (0.1, 0.9), va="center", arrowprops={"arrowstyle": "->", "color": "red"})
    ax.set_xticks([])
    ax.set_yticks([])
    for kind in ("raster", "svg"):
        bg = figure_background(ax, kind=kind)
        text = Text.get_window_extent(note, fig.canvas.get_renderer())
        (rect,) = bg.text_rects
        assert rect == pytest.approx(bg.frame.rect(*text.extents))
        if kind == "raster":  # the arrow is drawn into the background
            r, g, b = (bg.background[..., k].astype(int) for k in range(3))
            assert ((r > 200) & (g < 100) & (b < 100)).sum() > 100
    # a frame around a text belongs to it
    note.set_bbox({"boxstyle": "round,pad=1"})
    (framed,) = figure_background(ax).text_rects
    assert framed[3] > rect[3] + 1.9 * note.get_fontsize() * 100 / 72


def test_a_priority_lets_important_labels_cover_minor_dots() -> None:
    fig, ax, x, y = scatter(40)
    names = [f"n{i}" for i in range(40)]
    avoid = label_points(ax, x, y, names, priority=list(range(40)), draw=False).result.problem["avoid"]
    assert avoid["label"]["lower_items"] == 10 and avoid["leader"]["lower_items"] == 2.5
    plain = label_points(ax, x, y, names, draw=False).result.problem
    assert "lower_items" not in plain.get("avoid", {}).get("label", {})
    own = label_points(ax, x, y, names, priority=list(range(40)), avoid={"lower_items": "hard"}, draw=False)
    assert own.result.problem["avoid"]["label"]["lower_items"] == "hard"


def test_leader_lines() -> None:
    fig, ax, x, y = scatter(60)
    out = label_points(ax, x, y, [f"name{i}" for i in range(60)], models=["distant"], leaders="straight", max_labels=8)
    with_leaders = [p for p in out.result.placed if p.leader is not None]
    assert with_leaders and len(out.leaders) >= len(with_leaders)
    assert all(isinstance(ln, Line2D) for ln in out.leaders)
    for ln in out.leaders:
        assert ln in ax.get_children()
        assert len(ln.get_xdata()) >= 2


def test_the_artists_of_an_item() -> None:
    fig, ax, x, y = scatter(2)
    out = label_points(ax, x, y, ["New York\n8.3M", "Rome"], ids=["ny", "rome"], models=["distant"])
    ny = out.by_id["ny"]
    assert [t.get_text() for t in ny if isinstance(t, Text)] == ["New York", "8.3M"]
    assert any(isinstance(a, Line2D) for a in ny)
    assert {id(a) for artists in out.by_id.values() for a in artists} == {id(a) for a in out.artists}


def test_raster_background_has_no_text() -> None:
    fig, ax, x, y = scatter(30)
    ax.text(0.0, 0.0, "MMMMMMMM", fontsize=30, ha="center", va="center", color="red")
    bg = figure_background(ax)
    img = bg.background
    assert img.dtype == np.uint8 and img.ndim == 3 and img.shape[2] == 4
    assert img.shape[1] == bg.frame.width and img.shape[0] == bg.frame.height
    red = (img[:, :, 0] > 200) & (img[:, :, 1] < 80) & (img[:, :, 2] < 80)
    assert not red.any()
    # ... while the normal rendering shows it
    fig.canvas.draw()
    full = np.asarray(fig.canvas.buffer_rgba())
    assert ((full[:, :, 0] > 200) & (full[:, :, 1] < 80) & (full[:, :, 2] < 80)).any()
    assert bg.options["background_options"] == {"ink": {"background": "#ffffff"}}
    assert any(r[2] > 50 for r in bg.text_rects)  # the hidden text is an obstacle instead


def test_svg_background_mode() -> None:
    fig, ax, x, y = scatter(80)
    ax.axvspan(-0.5, 0.5, color="black")  # a big filled band
    out = label_points(
        ax, x, y, [f"q{i}" for i in range(80)],
        background="svg", avoid={"ink": "hard"}, max_labels=30,
    )
    res = out.result
    svg = res.problem["obstacles"]["svg"]
    assert "<svg" in svg["source"] and svg["classes"] == svg_classes(["la-bg-figure", "la-bg-axes-0"])
    # the canvas is the region, as with an image
    box = ax.get_window_extent()
    assert res.problem["canvas"] == {"width": pytest.approx(box.width), "height": pytest.approx(box.height)}
    assert res.stats["hard_violations"] == 0
    assert "ink" in res.stats["grid"]["classes"] and "points" in res.stats["grid"]["classes"]
    # no label on the band
    fig.canvas.draw()
    band = ax.transData.transform([(-0.5, 0), (0.5, 0)])[:, 0]
    for bb in extents(out.texts, fig):
        assert bb.x1 <= band[0] + 1 or bb.x0 >= band[1] - 1
    # the background patches did not leak into the obstacles
    assert ax.patch.get_gid() is None and fig.patch.get_gid() is None


def test_svg_dots_of_different_sizes_are_points() -> None:
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    rng = np.random.default_rng(1)
    ax.scatter(rng.random(50), rng.random(50), s=rng.uniform(10, 200, 50))
    ax.axis("off")
    out = label_points(ax, [0.5], [0.5], ["x"], background="svg", draw=False)
    assert out.result.stats["grid"]["classes"] == ["points"]


def test_matplotlib_svg_file_as_background() -> None:
    """A figure saved as SVG, used directly as ``background=`` with explicit rules."""
    fig, ax = plt.subplots(figsize=(4, 3), dpi=100)
    ax.bar([0, 1, 2], [3, 1, 2], color="C0")
    fig.patch.set_gid("la-bg-figure")
    ax.patch.set_gid("la-bg-axes-0")
    buf = io.StringIO()
    fig.savefig(buf, format="svg")
    svg = buf.getvalue()
    fig.canvas.draw()
    w, h = fig.bbox.width, fig.bbox.height
    # anchors: the bar tops in canvas px (y down)
    tops = ax.transData.transform([(0, 3), (1, 1), (2, 2)])
    anchors = [(px, h - py) for px, py in tops]
    res = la.place(
        anchors, ["three", "one", "two"], canvas=(w, h), background=svg,
        svg_classes=svg_classes(), avoid={"ink": "hard"}, models=["adjacent"],
    )
    assert res.stats["hard_violations"] == 0 and res.warnings == []
    assert "ink" in res.stats["grid"]["classes"]
    bars = [b.get_window_extent() for b in ax.patches]
    for p in res.placed:
        assert p.box is not None
        for bb in bars:
            top, bottom = h - bb.y1, h - bb.y0
            inside_x = min(p.box.x1, bb.x1) - max(p.box.x, bb.x0) > 0.5
            inside_y = min(p.box.y1, bottom) - max(p.box.y, top) > 0.5
            assert not (inside_x and inside_y), (p.id, p.box)
    # A label in empty axes space: with the explicit rules the axes background patch is
    # ignored; with the preset rules it (< 90 % of the figure, so not `:background`) is
    # classed `lines` and the whole label covers it: the `lines` weight, 3, per em² of label.
    empty = [(w * 0.75, h * 0.2)]
    explicit = la.place(empty, ["x"], canvas=(w, h), background=svg, svg_classes=svg_classes(), include="cost_breakdown")
    preset = la.place(empty, ["x"], canvas=(w, h), background=svg, include="cost_breakdown")
    assert explicit.placements[0].raw["cost_breakdown"].get("lines", 0.0) < 0.2  # spines only
    box = preset.placements[0].box
    assert preset.placements[0].raw["cost_breakdown"]["lines"] == pytest.approx(3 * box.w * box.h / 12 ** 2)


def test_figure_region_and_log_scale() -> None:
    rng = np.random.default_rng(4)
    x = 10 ** rng.uniform(0, 3, 50)
    y = rng.uniform(0, 1, 50)
    fig, ax = plt.subplots(figsize=(5, 4), dpi=80)
    ax.scatter(x, y, s=9)
    ax.set_xscale("log")
    out = label_points(ax, x, y, [f"v{i}" for i in range(50)], region="figure", max_labels=15)
    res = out.result
    assert res.problem["canvas"] == {"width": 400.0, "height": 320.0}
    assert res.stats["hard_violations"] == 0
    # texts sit next to their points in display space
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    disp = ax.transData.transform(np.column_stack([x, y]))
    by_text = {t.get_text(): t for t in out.texts}
    for p in res.placed:
        bb = by_text[p.lines[0]].get_window_extent(renderer)
        px, py = disp[int(p.id)]
        gap = max(bb.x0 - px, px - bb.x1, bb.y0 - py, py - bb.y1, 0.0)
        assert gap < 40, (p.id, gap)


def test_margin_labels_are_kept_by_a_tight_bounding_box() -> None:
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    fig.subplots_adjust(right=0.7)
    ax.plot([0, 10], [0, 1])
    ax.set_xlim(0, 10)
    out = label_points(ax, [10], [1], ["United Kingdom"], region="figure", position_order=["right"])
    fig.canvas.draw()
    tight = fig.get_tightbbox(fig.canvas.get_renderer())
    (text,) = extents(out.texts, fig)
    assert text.x1 > ax.get_window_extent().x1 + 50  # in the margin
    assert text.x1 / fig.dpi <= tight.x1


def test_no_background_no_draw_and_removal() -> None:
    fig, ax, x, y = scatter(30)
    n_children = len(ax.get_children())
    out = label_points(ax, x, y, [f"s{i}" for i in range(30)], background=None, draw=False, measure=False)
    assert out.texts == [] and out.leaders == []
    assert len(ax.get_children()) == n_children
    assert "obstacles" not in out.result.problem or "raster" not in out.result.problem["obstacles"]
    drawn = label_points(ax, x, y, [f"s{i}" for i in range(30)])
    assert len(ax.get_children()) > n_children
    drawn.remove()
    assert len(ax.get_children()) == n_children
    drawn.remove()  # nothing left to remove
    cleared = label_points(ax, x, y, [f"s{i}" for i in range(30)])
    ax.clear()
    cleared.remove()


def test_non_finite_points_are_skipped() -> None:
    fig, ax = plt.subplots()
    x = np.array([0.0, np.nan, 1.0, 2.0])
    y = np.array([0.0, 1.0, np.inf, 2.0])
    ax.scatter(x, y)
    out = label_points(
        ax, x, y, ["a", "b", "c", "d"], ids=["A", "B", "C", "D"], attrs=[{"k": i} for i in range(4)],
        regions=["R", "S", "T", "U"], vector=[{"region": r, "rects": [[0, 0, 9, 9]]} for r in "RU"],
    )
    assert [p.id for p in out.result.placements] == ["A", "D"]
    assert [(it["attrs"], it["region"]) for it in out.result.problem["items"]] == [({"k": 0}, "R"), ({"k": 3}, "U")]
    soft = label_points(ax, x, y, ["a", "b", "c", "d"], regions="soft", draw=False)
    assert soft.result.problem["placement"]["regions"] == "soft"


def test_missing_labels_are_not_drawn() -> None:
    fig, ax, x, y = scatter(4)
    out = label_points(ax, x, y, ["a", None, float("nan"), " "])
    assert [it["label"]["text"].strip() for it in out.result.problem["items"]] == ["a", "", "", ""]
    assert [t.get_text() for t in out.texts if t.get_text().strip()] == ["a"]


def test_dates_and_categories_use_the_axis_units() -> None:
    pd = pytest.importorskip("pandas")
    dates = pd.date_range("2024-01-01", periods=60, freq="D")
    fig, ax = plt.subplots()
    ax.plot(dates, np.sin(np.arange(60) / 6))
    picks = [10, 30, 50]
    out = label_points(ax, dates[picks], np.sin(np.asarray(picks) / 6), ["a", "b", "c"])
    assert len(out.result.placed) == 3
    for t, i in zip(out.texts, picks):  # each label next to its point
        tx, ty = t.get_position()
        assert abs(tx - matplotlib.dates.date2num(dates[i])) < 5
    fig, ax = plt.subplots()
    ax.scatter(["apples", "pears", "plums"], [3, 5, 2])
    out = label_points(ax, ["apples", "pears", "plums"], [3, 5, 2], ["a", "b", "c"])
    assert [p.anchor for p in out.result.placed] == [p.anchor for p in label_points(ax, [0, 1, 2], [3, 5, 2], ["a", "b", "c"], draw=False).result.placed]


def test_line_feeds_break_lines() -> None:
    fig, ax = plt.subplots()
    ax.scatter([1, 2], [1, 2])
    seen: List[str] = []
    measure = text_measure(fig)

    def spy(text: str, font: la.FontSpec) -> la.TextMetrics:
        seen.append(text)
        return measure(text, font)

    out = label_points(ax, [1, 2], [1, 2], ["Paris\n2.1M", "Rome"], measure=spy)
    assert sorted(t.get_text() for t in out.texts) == ["2.1M", "Paris", "Rome"]
    assert not any("\n" in t for t in seen)


def test_points_outside_the_canvas_warn() -> None:
    fig, ax = plt.subplots()
    ax.scatter([0, 1], [0, 1])
    with pytest.warns(UserWarning, match="none of the 2 points lies inside the axes"):
        out = label_points(ax, [100, 200], [100, 200], ["a", "b"])
    assert out.result.placed == []


def test_fixing_the_limits_of_empty_axes_warns() -> None:
    fig, axs = plt.subplots(1, 3, sharex=True, sharey=True)
    axs[0].scatter([1, 2], [1, 2])
    with pytest.warns(UserWarning, match="axes that share them have no data yet") as seen:
        label_points(axs[0], [1, 2], [1, 2], ["a", "b"])
    assert [w.filename for w in seen] == [__file__]
    # all panels plotted first (the last one stays unused): nothing to warn about
    fig, axs = plt.subplots(1, 3, sharex=True, sharey=True)
    for k in (1, 2):
        axs[k - 1].scatter([k, 5 * k], [1, 2])
    axs[2].set_visible(False)
    with warnings.catch_warnings():
        warnings.simplefilter("error", UserWarning)
        for k in (1, 2):
            label_points(axs[k - 1], [k, 5 * k], [1, 2], ["a", "b"])
    assert axs[0].get_xlim()[1] > 10


def test_engine_warnings_are_passed_on() -> None:
    fig, ax, x, y = scatter(5)
    with pytest.warns(UserWarning) as seen:
        out = label_points(ax, x, y, list("abcde"), priority="population", avoid={"dots": "hard"})
    assert [str(w.message) for w in seen] == [w["message"] for w in out.result.warnings]
    assert len(seen) == 2 and {w.filename for w in seen} == {__file__}


def test_font_keys_of_text_kw_are_measured() -> None:
    fig, ax, x, y = scatter(20)
    out = label_points(ax, x, y, [f"label {i}" for i in range(20)], text_kw={"size": 12, "weight": "bold", "color": "C3"})
    fig.canvas.draw()
    for t, bb in zip(out.texts, extents(out.texts, fig)):
        p = next(q for q in out.result.placed if t.get_text() in q.lines)
        assert p.box is not None and p.text is not None
        assert t.get_fontsize() == pytest.approx(12 * p.text["scale"]) and t.get_color() == "C3"
        assert bb.width == pytest.approx(max(p.text["line_widths"]), abs=1.0)
    with pytest.raises(TypeError, match="fontsize is given twice"):
        label_points(ax, x, y, ["a"] * 20, fontsize=8, text_kw={"fontsize": 12})
    with pytest.raises(TypeError, match=r"text_kw\['rotation'\] would change the drawn labels"):
        label_points(ax, x, y, ["a"] * 20, text_kw={"rotation": 30})


def test_the_label_font_comes_from_rcparams_unless_it_is_given() -> None:
    part = la.Text("part", font=la.Font(style="italic"))
    labels = ["plain", la.Text("own", font=la.Font(style="normal", weight=700)), la.Composite([la.Icon(9, 9), part])]

    def fonts(**kw: Any) -> List[Tuple[str, str, int]]:
        fig, ax = plt.subplots()
        ax.set(xlim=(-1, 3), ylim=(-1, 3))
        out = label_points(ax, [0, 1, 2], [0, 1, 0], labels, **kw)
        return [(t.get_text(), t.get_fontstyle(), t.get_fontweight()) for t in out.texts]

    assert fonts() == [("plain", "normal", 400), ("own", "normal", 700), ("part", "italic", 400)]
    assert fonts(fontstyle="oblique")[0] == ("plain", "oblique", 400)
    with plt.rc_context({"font.weight": "bold", "font.style": "italic"}):
        assert fonts() == [("plain", "italic", 700), ("own", "normal", 700), ("part", "italic", 700)]
        assert fonts(fontstyle="normal", fontweight=300)[0] == ("plain", "normal", 300)


def test_temporary_canvas_is_restored() -> None:
    from matplotlib.backends.backend_svg import FigureCanvasSVG
    from matplotlib.figure import Figure

    fig = Figure(figsize=(4, 3), dpi=100)
    canvas = FigureCanvasSVG(fig)
    ax = fig.add_subplot()
    ax.scatter([1, 2, 3], [1, 4, 9])
    out = label_points(ax, [1, 2, 3], [1, 4, 9], ["a", "b", "c"])
    assert fig.canvas is canvas
    assert len(out.result.placed) == 3


def test_only_a_canvas_on_screen_is_redrawn() -> None:
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.backends.backend_pdf import FigureCanvasPdf

    fig, ax, x, y = scatter(20)
    names = [f"n{i}" for i in range(20)]
    boxes = [p.box for p in label_points(ax, x, y, names, draw=False).result.placements]
    FigureCanvasPdf(fig)
    out = label_points(ax, x, y, names)
    assert fig.dpi == 100 and [p.box for p in out.result.placements] == boxes
    out.remove()

    class Window(FigureCanvasAgg):
        required_interactive_framework = "tk"
        redraws = 0

        def draw_idle(self, *args: Any, **kwargs: Any) -> None:
            self.redraws += 1

    window = Window(fig)
    label_points(ax, x, y, names)
    assert window.redraws == 1


def test_text_measure_matches_matplotlib() -> None:
    fig, ax = plt.subplots(dpi=100)
    fig.canvas.draw()
    measure = text_measure(fig)
    m = measure("Hello", la.FontSpec("default", 400, False, 20.0))
    t = ax.text(0, 0, "Hello", fontsize=20 * 72 / 100)
    fig.canvas.draw()
    bb = t.get_window_extent()
    assert m.width == pytest.approx(bb.width, abs=1.0)
    assert m.ascent > m.descent > 0
    assert measure("", la.FontSpec("default", 400, False, 20.0)).width == 0.0


@pytest.mark.parametrize(
    "label", [r"$\frac{a}{b}$", "$R_0 = 2.5$", r"the slope $\alpha_1 + b$ of the fit", "a sum\n$\\sum_{i=1}^n x_i$\nof x"]
)
def test_formulas_stay_whole_in_boxes_of_their_height(label: str) -> None:
    fig, ax = plt.subplots(figsize=(3, 3), dpi=100)
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    out = label_points(ax, [0.5, 0.5], [0.5, 0.45], [label, label], ids=["a", "b"], wrap=40)
    assert [t.get_text() for t in out.texts] == [label] * len(out.result.placed) != []
    fig.canvas.draw()
    top = fig.bbox.height - math.floor(fig.bbox.height - ax.get_window_extent().y1)
    boxes = extents(out.texts, fig)
    for p, bb in zip(out.result.placed, boxes):
        assert p.box is not None
        assert bb.height <= p.box.h and bb.y1 <= top - p.box.y + 0.5 and bb.y0 >= top - p.box.y1 - 0.5
    assert not any(overlaps(a, b) for i, a in enumerate(boxes) for b in boxes[i + 1 :])


def test_dollar_signs_are_measured_as_drawn() -> None:
    fig, ax = plt.subplots(dpi=100)
    ax.scatter([1, 2], [1, 2])
    for label, text_kw in ((r"\$5 to \$6 each", {}), ("$5 to $6 each", {"parse_math": False})):
        out = label_points(ax, [1], [1], [label], text_kw=text_kw)
        (bb,) = extents(out.texts, fig)
        assert out.result.placed[0].text["line_widths"][0] == pytest.approx(bb.width, abs=1.5)


@pytest.mark.parametrize("more", ["", "\nn = 5", "\nn = 5\nLagos"])
@pytest.mark.parametrize("box", [{}, {"pad": 8}, {"boxstyle": "round"}, {"boxstyle": "square,pad=1"}])
def test_a_box_around_the_text_belongs_to_the_label(box: Any, more: str) -> None:
    fig, ax, x, y = scatter(25)
    out = label_points(ax, x, y, [f"site {i}{more}" for i in range(25)], marker_size=16, text_kw={"bbox": box})
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    assert len(out.texts) == len(out.result.placed) > 0  # one box around all lines
    boxes = [t.get_bbox_patch().get_window_extent(renderer) for t in out.texts]
    assert not any(overlaps(a, b, tol=1.0) for i, a in enumerate(boxes) for b in boxes[i + 1 :])
    for p, bb in zip(out.result.placed, boxes):
        px, py = ax.transData.transform((x[int(p.id)], y[int(p.id)]))
        gap = math.hypot(max(bb.x0 - px, 0.0, px - bb.x1), max(bb.y0 - py, 0.0, py - bb.y1))
        assert gap >= 2.0 * 100 / 72 - 0.5  # the dot's radius
        # as large as the label, whatever the version of matplotlib makes of the lines
        assert p.box is not None and bb.height == pytest.approx(p.box.h, abs=2.0) and bb.height <= p.box.h
    own = label_points(ax, x, y, ["a"] * 25, padding=3, text_kw={"bbox": box}, draw=False).result
    assert own.problem["defaults"]["padding"] == 3


@pytest.mark.parametrize("layout", ["constrained", "tight", "compressed"])
def test_labels_stay_at_their_points_with_a_layout_engine(layout: str) -> None:
    """Reading the figure without its texts must not let the layout engine move the axes."""
    rng = np.random.default_rng(3)
    x, y = rng.uniform(0, 10, 30), rng.uniform(0, 10, 30)
    try:
        fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=100, layout=layout)
    except ValueError:
        pytest.skip(f"matplotlib {matplotlib.__version__} has no layout {layout!r}")
    ax.scatter(x, y, s=16)
    ax.set_title("A title")
    ax.set_xlabel("x")
    ax.set_ylabel("y")
    fig.canvas.draw()
    position = ax.get_position().bounds
    out = label_points(ax, x, y, [f"point {i}" for i in range(30)])
    assert ax.get_position().bounds == pytest.approx(position)
    fig.canvas.draw()
    assert ax.get_position().bounds == pytest.approx(position)
    assert len(out.result.placed) == 30
    # every label is where the engine put it: beside its point, on no other label
    boxes = extents(out.texts, fig)
    assert not any(overlaps(a, b) for i, a in enumerate(boxes) for b in boxes[i + 1 :])


@pytest.mark.parametrize("weight", ["semibold", "light", "bold", 600])
def test_matplotlib_weight_names(weight: Any) -> None:
    fig, ax, x, y = scatter(20)
    out = label_points(ax, x, y, [f"p{i}" for i in range(20)], fontweight=weight)
    number = {"semibold": 600, "light": 200, "bold": 700}.get(weight, weight)
    assert out.texts and all(t.get_fontweight() in (weight, number) for t in out.texts)


def line_chart() -> Tuple[Any, Any, List[Line2D]]:
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    x = np.linspace(0, 10, 200)
    lines = [
        ax.plot(x, np.sin(x) + 0.3 * x, label="signal alpha", lw=1.5)[0],
        ax.plot(x, 4 - 0.35 * x, label="trend beta", lw=1.5)[0],
        ax.plot(x, 0.05 * x**2, label="growth gamma", lw=1.5)[0],
    ]
    ax.plot(x, 0 * x + 5.5, color="0.8")  # no label: not labeled, like in a legend
    return fig, ax, lines


def test_label_lines_labels_the_lines_of_an_axes_along_them() -> None:
    fig, ax, lines = line_chart()
    out = label_lines(ax)
    assert isinstance(out, MatplotlibLabels)
    res = out.result
    assert [it["anchor"]["type"] for it in res.problem["items"]] == ["line"] * 3
    assert [it["label"]["text"] for it in res.problem["items"]] == ["signal alpha", "trend beta", "growth gamma"]
    # the stroke width in px: 1.5 pt at 100 dpi
    assert res.problem["items"][0]["anchor"]["width"] == pytest.approx(1.5 * 100 / 72)
    assert res.stats["placed"] == 3 and res.stats["hard_violations"] == 0
    assert all(p.model == "internal" and p.rotation != 0 for p in res.placements)
    # one text per label, turned with its line (matplotlib turns counter-clockwise), in its colour
    assert len(out.texts) == 3
    for text, p, line in zip(out.texts, res.placements, lines):
        assert text.get_rotation() == pytest.approx(-p.rotation % 360)
        assert text.get_rotation_mode() == "anchor"
        assert text.get_color() == line.get_color()
    # the straight line falls to the right on screen: 0.35 data units per x unit
    (x0, y0), (x1, y1) = ax.transData.transform([(0, 4), (10, 0.5)])
    assert res.placements[1].rotation == pytest.approx(math.degrees(math.atan2(y0 - y1, x1 - x0)), abs=0.01)
    # the drawn text is centered where the engine put the label
    fig.canvas.draw()
    bb = out.texts[1].get_window_extent(fig.canvas.get_renderer())
    box = res.placements[1].box
    ax_box = ax.get_window_extent(fig.canvas.get_renderer())
    cx = box.x + box.w / 2 + math.floor(ax_box.x0)
    assert (bb.x0 + bb.x1) / 2 == pytest.approx(cx, abs=1.5)


def test_a_confidence_band_keeps_labels_along_their_lines() -> None:
    fig, ax = plt.subplots(figsize=(4, 3), dpi=100)
    t = np.linspace(0, 10, 80)
    for k in range(5):
        y = np.sin(t / 2 + k) + k * 1.6
        ax.plot(t, y, label=f"Series {k} of 5")
        ax.fill_between(t, y - 0.3, y + 0.3, alpha=0.2)
    res = label_lines(ax, draw=False).result
    assert [p.model for p in res.placements] == ["internal"] * 5
    # with ink as dear as for the labels of points, some would leave their line
    res = label_lines(ax, avoid={"ink": 1}, draw=False).result
    assert any(p.model != "internal" for p in res.placements)


def test_label_lines_takes_arrays_widths_and_place_options() -> None:
    # (empty axes: nothing drawn that a label on its line would cover)
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    ax.set_xlim(0, 10)
    ax.set_ylim(0, 4)
    xy = np.column_stack([np.linspace(0, 10, 50), np.linspace(1, 3, 50)])
    gap = np.array([[0.0, 0.0], [1.0, 0.2], [np.nan, np.nan], [2.0, 1.0], [5.0, 1.5], [9.0, 2.5]])
    out = label_lines(
        ax, [xy, gap], ["rising", "after the gap"], linewidth=[9.0, 1.0], rotation=0,
        item_placement=[{"internal": "prefer"}, None], text_kw={"color": "black"}, ids=["r", "g"],
    )
    res = out.result
    assert res.problem["placement"]["rotation"] == 0
    assert res.problem["items"][0]["anchor"]["width"] == pytest.approx(9.0 * 100 / 72)
    # of a line with a gap, the longest run of finite points
    assert len(res.problem["items"][1]["anchor"]["points"]) == 3
    assert res["r"].anchor_side == "internal" and res["r"].rotation == 0
    assert all(t.get_rotation() == 0 and t.get_color() == "black" for t in out.texts)
    with pytest.raises(ValueError, match="labels is required"):
        label_lines(ax, [xy])
    with pytest.raises(TypeError, match="keyword argument 'color': properties of the texts go into text_kw"):
        label_lines(ax, color="red")
    with pytest.raises(TypeError, match="computes 'marks' itself"):
        label_lines(ax, marks=[])
    # nothing to label: no artists
    empty = label_lines(ax, [])
    assert empty.result.placements == [] and empty.texts == []


def test_label_lines_labels_what_a_legend_lists() -> None:
    fig, ax = plt.subplots()
    x = np.arange(10)
    bars = ax.errorbar(x, np.sin(x / 3), yerr=0.1, label="arm A", capsize=3)
    ax.errorbar(x, np.sin(x / 3) + 1, yerr=0.1, fmt="none", label="no line")
    ax.plot(x, x / 5, label="hidden")[0].set_visible(False)
    ax.fill_between(x, 3, 4, label="band")
    out = label_lines(ax)
    assert [t.get_text() for t in out.texts] == ["arm A"]
    assert out.texts[0].get_color() == bars[0].get_color()
    assert [t.get_text() for t in label_lines(ax, [bars]).texts] == ["arm A"]
    assert label_lines(ax, [bars], text_kw={"c": "black"}).texts[0].get_color() == "black"
    ax.clear()
    ax.plot(x, x)
    with pytest.warns(UserWarning, match="no line of the axes has a label"):
        assert label_lines(ax).texts == []


def test_step_curves_are_labeled_along_their_steps() -> None:
    fig, ax = plt.subplots()
    ax.step([0, 1, 2], [0, 1, 0], where="post", label="steps")
    points = label_lines(ax, draw=False).result.problem["items"][0]["anchor"]["points"]
    assert len(points) == 5  # both ends of every step
    assert all(a[0] == pytest.approx(b[0]) or a[1] == pytest.approx(b[1]) for a, b in zip(points, points[1:]))


def test_labels_keep_off_the_other_lines() -> None:
    """A line without a label is an obstacle, a confidence band around it is not."""
    fig, ax = plt.subplots(figsize=(6, 4), dpi=100)
    x = np.linspace(0, 10, 100)
    ax.plot(x, 0 * x, label="flat")
    ax.fill_between(x, -1, 1, alpha=0.2)
    for k in (-3, -2, -1, 1, 2, 3):  # lines through all places at "flat" but those at its left end
        ax.plot(x[30:], 0 * x[30:] + 0.05 * k, color="0.7")
    ax.plot([5, 6], [0.5, np.nan], "o")  # markers only
    out = label_lines(ax)
    layers = [v for v in out.result.problem["obstacles"]["vector"] if v["class"] == "lines"]
    assert len(layers) == 7
    fig.canvas.draw()
    (bb,) = extents(out.texts, fig)
    assert out.leaders == [] and bb.x1 <= ax.transData.transform((x[30], 0))[0]
