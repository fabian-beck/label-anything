"""The builder and the one-call API produce the expected problem dicts."""

from __future__ import annotations

import inspect
import math
from typing import Any, Dict

import pytest

import label_anything as la
from label_anything.problem import ALL_OPTIONS, OPTION_PATHS, SECTIONS


def get_path(d: Dict[str, Any], path: str) -> Any:
    for k in path.split("."):
        d = d[k]
    return d


def test_excerpt_example_problem() -> None:
    anchors = [(100.0, 100.0), (104.0, 102.0), (300.0, 200.0)]
    res = la.place(
        anchors=anchors,
        labels=["Alpha", la.Icon(16, 16), la.Composite([la.Icon(12, 12), "Gamma"], gap=3)],
        canvas=(800, 600),
        font_size=11,
        avoid={"ink": 0.5, "outliers": "hard"},
        leaders=la.Leaders(style="angles", angles=range(0, 360, 45)),
        preset="scatter",
        attrs=[{"cbo": 3}, {"cbo": 10}, {"cbo": 7}],
        priority=la.Priority.outlierness(k=5) + 0.5 * la.Priority.attr("cbo") - 0.2 * la.Priority.label_size(),
        omission="strict",
        max_labels=None,
    )
    assert res.problem == {
        "canvas": {"width": 800.0, "height": 600.0},
        "preset": "scatter",
        "defaults": {"font": {"size": 11}},
        "items": [
            {"anchor": {"type": "point", "x": 100.0, "y": 100.0}, "label": {"type": "text", "text": "Alpha"}, "attrs": {"cbo": 3}},
            {"anchor": {"type": "point", "x": 104.0, "y": 102.0}, "label": {"type": "icon", "width": 16, "height": 16}, "attrs": {"cbo": 10}},
            {
                "anchor": {"type": "point", "x": 300.0, "y": 200.0},
                "label": {"type": "composite", "gap": 3, "parts": [{"type": "icon", "width": 12, "height": 12}, {"type": "text", "text": "Gamma"}]},
                "attrs": {"cbo": 7},
            },
        ],
        "avoid": {"label": {"ink": 0.5, "outliers": "hard"}},
        "leaders": {"style": "angles", "angles": [0.0, 45.0, 90.0, 135.0, 180.0, 225.0, 270.0, 315.0]},
        "priority": {
            "omission": "strict",
            "terms": [
                {"builtin": "outlierness", "k": 5},
                {"attr": "cbo", "weight": 0.5},
                {"builtin": "label_size", "weight": -0.2},
            ],
        },
    }
    assert res.stats["hard_violations"] == 0
    assert isinstance(res.omission_order, list)


def test_builder_fluent_api() -> None:
    p = (
        la.Problem(preset="map")
        .canvas(400, 300, padding=2, region=(10, 10, 380, 280))
        .item((10, 20), "A", id="a", attrs={"pop": 3}, mark=la.Mark.rect(8, 4), priority=2.5, tier=1, required=True, region="FR")
        .item(la.Area([(50, 50), (150, 50), (150, 120)]), la.Text("Lake", font=la.Font(weight="bold")), id="lake", group="water", keep_with=["a"])
        .items([(200, 200), (210, 205)], ["x", "y"], ids=["x", "y"], groups=["g", None], svg_ids=["node-x", None])
        .vector("roads", polylines=[[[0, 0], [400, 300]]], width=3)
        .avoid(roads=0.8, text="hard")
        .avoid_leader({"roads": 0.3})
        .leaders("elbow", port="side-center", angles=(45, 135))
        .priority(la.Priority.attr("pop", normalize="minmax"))
        .tier("attrs.pop > 2", 2)
        .option("output.include", ["cost_breakdown"])
        .set(max_labels=10, effort="low", time_budget_ms=50, degrade=["wrap", "omit"], coverage=("attrs.region", 2))
    )
    assert len(p) == 4
    assert p.build() == {
        "canvas": {"width": 400.0, "height": 300.0, "padding": 2, "region": [10.0, 10.0, 380.0, 280.0]},
        "preset": "map",
        "items": [
            {
                "id": "a",
                "anchor": {"type": "point", "x": 10.0, "y": 20.0, "mark": {"shape": "rect", "w": 8, "h": 4}},
                "label": {"type": "text", "text": "A"},
                "attrs": {"pop": 3},
                "priority": 2.5,
                "tier": 1,
                "required": True,
                "region": "FR",
            },
            {
                "id": "lake",
                "anchor": {"type": "area", "polygon": [[50.0, 50.0], [150.0, 50.0], [150.0, 120.0]]},
                "label": {"type": "text", "text": "Lake", "font": {"weight": "bold"}},
                "group": "water",
                "keep_with": ["a"],
            },
            {"id": "x", "anchor": {"type": "point", "x": 200.0, "y": 200.0}, "label": {"type": "text", "text": "x"}, "group": "g", "svg_id": "node-x"},
            {"id": "y", "anchor": {"type": "point", "x": 210.0, "y": 205.0}, "label": {"type": "text", "text": "y"}},
        ],
        "obstacles": {"vector": [{"class": "roads", "polylines": [[[0, 0], [400, 300]]], "width": 3}]},
        "avoid": {"label": {"roads": 0.8, "text": "hard"}, "leader": {"roads": 0.3}},
        "leaders": {"style": "elbow", "port": "side-center", "angles": [45.0, 135.0]},
        "priority": {
            "terms": [{"attr": "pop", "normalize": "minmax"}],
            "tiers": [{"where": "attrs.pop > 2", "tier": 2}],
            "budget": {"max_labels": 10},
            "coverage": {"by": "attrs.region", "min_per_group": 2},
        },
        "solver": {"effort": "low", "time_budget_ms": 50},
        "degrade": ["wrap", "omit"],
        "output": {"include": ["cost_breakdown"]},
    }
    report = p.validate()
    assert report.valid, report.errors
    res = p.solve()
    assert res.stats["hard_violations"] == 0
    assert res["lake"].placed


def test_every_option_reaches_its_schema_path() -> None:
    samples: Dict[str, Any] = {
        "models": ["adjacent"], "position_order": "cartographic", "boundary": ["left"], "region": (0, 0, 10, 10),
        "transform": (1, 0, 0, 1, 0, 0), "coverage": "attrs.g", "degrade": ["omit"], "include": ["candidates"],
        "mark": {"shape": "circle", "r": 3}, "font_file": "font.ttf", "avoid_leader": {"ink": 0.1},
        "font_classes": [{"first": "5%", "scale": 1.3, "weight": "bold"}],
    }
    for key, path in OPTION_PATHS.items():
        value = samples.get(key, 7)
        built = la.Problem(**{key: value}).build()
        got = get_path(built, path)
        assert got is not None, key
        if key not in samples:
            assert got == 7, key


def test_keywords_cover_the_schema(problem_schema: Dict[str, Any]) -> None:
    defs = problem_schema["$defs"]
    paths = set(OPTION_PATHS.values())
    covered = {
        # sections with their own keyword (whole objects, or special handling)
        "canvas.width", "canvas.height", "defaults.font", "defaults.wrap",
        "avoid.label", "priority.terms", "priority.tiers", "priority.budget",
    }
    for section in ("canvas", "placement", "solver", "degradeOptions", "output", "textOptions", "itemDefaults", "avoid", "priority"):
        key = {"degradeOptions": "degrade_options", "textOptions": "text", "itemDefaults": "defaults"}.get(section, section)
        for prop in defs[section]["properties"]:
            full = f"{key}.{prop}"
            assert full in paths or full in covered, f"no keyword for {full}"
    for prop in defs["priority"]["properties"]["budget"]["properties"]:
        assert f"priority.budget.{prop}" in paths
    for prop in defs["font"]["properties"]:
        assert f"defaults.font.{prop}" in paths or prop == "style" and "defaults.font.style" in paths
    # leaders: the Leaders helper has one field per schema property
    assert {f.name for f in la.Leaders.__dataclass_fields__.values()} == set(defs["leaders"]["properties"])
    # every top-level field is a keyword of place() (items come from anchors/labels)
    params = set(inspect.signature(la.place).parameters)
    for prop in problem_schema["properties"]:
        if prop in ("$schema", "items", "version"):
            continue
        assert prop in params or prop in OPTION_PATHS, f"place() has no keyword for {prop}"
    # and place() exposes every builder option
    assert ALL_OPTIONS - {"version"} <= params, ALL_OPTIONS - params
    assert set(SECTIONS) <= params


def test_specific_keywords_win_over_sections() -> None:
    built = la.Problem(solver={"time_budget_ms": 10, "effort": "low"}, time_budget_ms=20).build()
    assert built["solver"] == {"time_budget_ms": 20, "effort": "low"}
    built = la.Problem(defaults={"font": {"size": 9, "family": "x"}}, font_size=14, font=la.Font(weight=700)).build()
    assert built["defaults"]["font"] == {"size": 14, "family": "x", "weight": 700}


def test_avoid_forms() -> None:
    flat = la.Problem(avoid={"ink": 0.5, "label": 2.0}).build()["avoid"]
    assert flat == {"label": {"ink": 0.5, "label": 2.0}}
    full = la.Problem(avoid={"label": {"ink": 1}, "leader": {"ink": 0.1}}).build()["avoid"]
    assert full == {"label": {"ink": 1}, "leader": {"ink": 0.1}}


def test_priority_forms() -> None:
    assert la.Problem(priority="cbo").build()["priority"] == {"terms": [{"attr": "cbo"}]}
    assert la.Problem(priority=[{"builtin": "degree", "weight": -1}]).build()["priority"] == {"terms": [{"builtin": "degree", "weight": -1}]}
    assert la.Problem(priority={"omission": "prefix"}).build()["priority"] == {"omission": "prefix"}
    res = la.place([(1, 1), (50, 50)], ["a", "b"], canvas=(100, 100), priority=[0.5, None], tiers=[None, 3])
    items = res.problem["items"]
    assert items[0]["priority"] == 0.5 and "priority" not in items[1]
    assert items[1]["tier"] == 3 and "tier" not in items[0]
    # numbers as a CSV file has them, from a generator
    res = la.place([(1, 1), (50, 50)], ["a", "b"], canvas=(100, 100), priority=(v for v in ["7", True]))
    assert [it["priority"] for it in res.problem["items"]] == [7.0, 1.0]
    with pytest.raises(la.ValidationError, match=r"/items/1/priority: expected a number \(got 'high'\)"):
        la.place([(1, 1), (50, 50)], ["a", "b"], canvas=(100, 100), priority=[1, "high"])
    with pytest.raises(TypeError, match=r"one number per item or a callable \(got 5\)"):
        la.Problem(priority=5)
    rules = la.place([(1, 1)], ["a"], canvas=(100, 100), tiers=[("attrs.x == 1", 2)]).problem["priority"]
    assert rules == {"tiers": [{"where": "attrs.x == 1", "tier": 2}]}


def test_per_item_options() -> None:
    res = la.place(
        [(10, 10), (40, 40), (70, 70)],
        ["a", "b", "c"],
        canvas=(100, 100),
        ids=["a", "b", "c"],
        attrs={"w": [1, 2, float("nan")]},
        marks=[3, None, la.Mark.ellipse(4, 2)],
        required={"b"},
        keep_with=[None, None, "set1"],
        regions=["FR", None, "DE"],
        item_placement=[{"models": ["adjacent"]}, None, None],
    )
    items = res.problem["items"]
    assert [it.get("attrs") for it in items] == [{"w": 1}, {"w": 2}, None]
    assert items[0]["anchor"]["mark"] == {"shape": "circle", "r": 3.0}
    assert "mark" not in items[1]["anchor"]
    assert items[2]["anchor"]["mark"] == {"shape": "ellipse", "rx": 4, "ry": 2}
    assert [it.get("required") for it in items] == [None, True, None]
    assert items[2]["keep_with"] == "set1"
    assert [it.get("region") for it in items] == ["FR", None, "DE"]
    assert "regions" not in res.problem.get("placement", {})  # one mode for all is an option of the problem
    assert la.place([(1, 1)], ["a"], regions="soft").problem["placement"] == {"regions": "soft"}
    assert items[0]["placement"] == {"models": ["adjacent"]}
    bools = la.place([(10, 10), (40, 40)], ["a", "b"], canvas=(100, 100), required=[True, False]).problem["items"]
    assert [it.get("required") for it in bools] == [True, False]


def test_attrs_from_a_dataframe() -> None:
    pd = pytest.importorskip("pandas")
    df = pd.DataFrame({"pop": [1.5, None], "name": ["x", "y"]})
    items = la.Problem().items([(1, 1), (2, 2)], df["name"], attrs=df).build()["items"]
    assert items[0]["attrs"] == {"pop": 1.5, "name": "x"}
    assert items[1]["attrs"] == {"name": "y"}


def test_dates_and_durations_in_attrs() -> None:
    import datetime as dt

    pd = pytest.importorskip("pandas")
    np = pytest.importorskip("numpy")
    df = pd.DataFrame({
        "when": pd.to_datetime(["2024-01-01T00:00", "2024-02-01T12:30", None]),
        "took": pd.to_timedelta([1, 2, 3], unit="h"),
    })
    items = la.Problem(canvas=(100, 100)).items([(10, 10), (50, 50), (90, 90)], ["a", "b", "c"], attrs=df).build()["items"]
    # ISO 8601 strings (they compare chronologically in expressions), seconds, NaT dropped
    assert [it["attrs"] for it in items] == [
        {"when": "2024-01-01T00:00:00", "took": 3600.0},
        {"when": "2024-02-01T12:30:00", "took": 7200.0},
        {"took": 10800.0},
    ]
    attrs = [
        {"d": dt.date(2024, 3, 1), "t": dt.timedelta(minutes=1), "n": np.datetime64("2024-03-01T10:00:00.000000000")},
        {"d": np.datetime64("2024-03-02"), "t": np.timedelta64(90, "s"), "n": np.datetime64("NaT", "s")},
    ]
    items = la.Problem().items([(1, 1), (2, 2)], ["a", "b"], attrs=attrs).build()["items"]
    assert items[0]["attrs"] == {"d": "2024-03-01", "t": 60.0, "n": "2024-03-01T10:00:00"}
    assert items[1]["attrs"] == {"d": "2024-03-02", "t": 90.0}
    res = la.place([(10, 10), (50, 50), (90, 90)], ["a", "b", "c"], canvas=(100, 100), attrs=df,
                   tiers=[("attrs.when >= '2024-01-15'", 1)])
    assert [p.priority["tier"] for p in res if p.priority] == [0, 1, 0]


def test_attrs_without_a_json_encoding() -> None:
    with pytest.raises(TypeError, match=r"/items/1/attrs/thing: a value of type .object. has no JSON encoding"):
        la.place([(1, 1), (2, 2)], ["a", "b"], attrs=[{}, {"thing": object()}])
    with pytest.raises(TypeError, match=r"/obstacles/vector/0/points/0: a value of type .object. has no JSON encoding"):
        la.Problem(canvas=(10, 10)).vector("dots", points=[object()]).to_json()


def test_per_item_values_before_the_items() -> None:
    pts, names = [(10, 10), (40, 40), (70, 70)], ["a", "b", "c"]
    items = la.Problem(canvas=(100, 100), priority=[3, None, 1], tiers=[1, 0, 0]).items(pts, names).build()["items"]
    assert [it.get("priority") for it in items] == [3.0, None, 1.0]
    assert [it.get("tier") for it in items] == [1, 0, 0]
    # the same as with the items, or set afterwards
    assert la.Problem(canvas=(100, 100)).items(pts, names, priority=[3, None, 1], tiers=[1, 0, 0]).build()["items"] == items
    assert la.Problem(canvas=(100, 100)).items(pts, names).set(priority=[3, None, 1], tiers=[1, 0, 0]).build()["items"] == items
    assert la.Problem(tiers=iter([1, 0, 0])).items(pts, names).build()["items"][0]["tier"] == 1
    assert la.Problem(tiers=[("attrs.x == 1", 2)]).build()["priority"] == {"tiers": [{"where": "attrs.x == 1", "tier": 2}]}
    with pytest.raises(ValueError, match=r"priority has 2 values \(given before the items\) but there are 3 items"):
        la.Problem(priority=[1, 2]).items(pts, names).build()
    with pytest.raises(ValueError, match="tiers has 2 values but there are 3 items"):
        la.Problem().items(pts, names).set(tiers=[1, 0])


def test_canvas_forms() -> None:
    for canvas in [(80, 60), [80, 60], {"width": 80, "height": 60}]:
        assert la.Problem(canvas=canvas).build()["canvas"] == {"width": 80, "height": 60}
    assert la.Problem().canvas(80, 60).build()["canvas"] == {"width": 80.0, "height": 60.0}
    for bad in [400, "400x300", (1, 2, 3)]:
        with pytest.raises(TypeError, match="canvas must be \\(width, height\\) or a dict"):
            la.place([(1, 1)], ["a"], canvas=bad)
    with pytest.raises(TypeError, match="canvas must be"):
        la.Problem().canvas(800)


def test_anchor_forms() -> None:
    pd = pytest.importorskip("pandas")
    df = pd.DataFrame({"x": [10, 50, 90], "y": [20.0, 60.0, 30.0]})
    res = la.place(df, ["a", "b", "c"], canvas=(100, 100))
    assert [p.anchor for p in res] == [(10.0, 20.0), (50.0, 60.0), (90.0, 30.0)]
    with pytest.raises(ValueError, match="needs two columns"):
        la.place(df.assign(z=1), ["a", "b", "c"], canvas=(100, 100))
    # dicts without a type: an area with a polygon, else a point
    items = la.Problem().item({"x": 1, "y": 2}, "p").item({"polygon": [(0, 0), (9, 0), (0, 9)]}, "a").build()["items"]
    assert [it["anchor"]["type"] for it in items] == ["point", "area"]
    # a line: the class, or a dict with points
    items = (
        la.Problem(rotation=45, fallback="none")
        .item(la.Line([(0, 0), (40, 30)], width=6, dot=la.Mark.circle(1)), "edge")
        .item({"points": [(0, 0), (9, 0)]}, "street")
        .build()
    )
    assert items["placement"] == {"rotation": 45, "fallback": "none"}
    assert items["items"][0]["anchor"] == {
        "type": "line",
        "points": [[0.0, 0.0], [40.0, 30.0]],
        "width": 6.0,
        "dot": {"shape": "circle", "r": 1},
    }
    assert items["items"][1]["anchor"]["type"] == "line"
    with pytest.raises(la.ValidationError) as info:
        la.place([{"X": 1, "Y": 2}], ["a"], canvas=(100, 100))
    assert {e["pointer"] for e in info.value.errors} >= {"/items/0/anchor/X", "/items/0/anchor/Y"}
    assert not any("polygon" in e["message"] for e in info.value.errors)
    # x and y as two sequences instead of (x, y) pairs
    with pytest.raises(ValueError, match=r"2 anchors but 3 labels \(anchors are \(x, y\) pairs: .* zip\(x, y\)\)"):
        la.place((df.x.tolist(), df.y.tolist()), ["a", "b", "c"], canvas=(100, 100))


def test_numpy_inputs() -> None:
    np = pytest.importorskip("numpy")
    pts = np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32)
    res = la.place(pts, np.array(["a", "b"]), canvas=(50, 50), attrs={"v": np.array([1, 2], dtype=np.int64)}, priority=np.array([0.1, 0.9]), max_labels=np.int64(5))
    items = res.problem["items"]
    assert items[0]["anchor"] == {"type": "point", "x": 1.0, "y": 2.0}
    assert items[1]["priority"] == pytest.approx(0.9)
    assert res.problem["priority"]["budget"]["max_labels"] == 5


def test_label_helpers() -> None:
    assert la.Text("A", alternatives=["a"], wrap=la.Wrap(60, 2, truncate="end"), padding="2px", align="center").to_dict() == {
        "type": "text", "text": "A", "alternatives": ["a"], "wrap": {"max_width": 60, "max_lines": 2, "truncate": "end"},
        "padding": "2px", "align": "center",
    }
    assert la.Text("A", wrap=80).to_dict()["wrap"] == {"max_width": 80}
    assert la.Text("A", wrap=(60, 2)).to_dict()["wrap"] == {"max_width": 60, "max_lines": 2}
    assert la.Box(30, 10, shape="rounded:3").to_dict() == {"type": "box", "width": 30, "height": 10, "shape": "rounded:3"}
    assert la.Icon(8, 8, shape="polygon", polygon=[(0, 0), (8, 0), (4, 8)]).to_dict()["polygon"] == [[0.0, 0.0], [8.0, 0.0], [4.0, 8.0]]
    assert la.Font("Noto Sans", 11, 700, "italic", 1.3).to_dict() == {"family": "Noto Sans", "size": 11, "weight": 700, "style": "italic", "line_height": 1.3}
    assert la.Leaders(style="curved", min_length=4, anchor_gap=1.5).to_dict() == {"style": "curved", "min_length": 4, "anchor_gap": 1.5}
    assert la.Mark.icon(10, 12, tip=(5, 12)) == {"shape": "icon", "w": 10, "h": 12, "tip": [5.0, 12.0]}
    assert la.Mark.from_svg(svg_id="n1") == {"shape": "from_svg", "svg_id": "n1"}
    with pytest.raises(ValueError):
        la.Mark.from_svg()
    items = la.Problem().items([(0, 0)] * 3, ["s", {"text": "t", "font": {"size": 9}}, 42]).build()["items"]
    assert [it["label"] for it in items] == [
        {"type": "text", "text": "s"},
        {"type": "text", "text": "t", "font": {"size": 9}},
        {"type": "text", "text": "42"},
    ]


def test_a_missing_label_is_an_empty_text() -> None:
    np = pytest.importorskip("numpy")
    pd = pytest.importorskip("pandas")
    missing = [None, math.nan, np.float32("nan"), np.datetime64("NaT", "s"), pd.NA, pd.NaT, la.Text(None), {"text": math.nan}]
    items = la.Problem().items([(0, 0)] * len(missing), missing).build()["items"]
    assert [it["label"] for it in items] == [{"type": "text", "text": ""}] * len(missing)


def test_priority_algebra() -> None:
    P = la.Priority
    a = P.outlierness(k=3) + 2 * P.attr("x") - P.label_size() / 4
    assert a.to_terms() == [
        {"builtin": "outlierness", "k": 3},
        {"attr": "x", "weight": 2.0},
        {"builtin": "label_size", "weight": -0.25},
    ]
    assert repr(a) == "Priority(outlierness(k=3) + 2*attr('x') - 0.25*label_size())"
    assert (-P.outlierness(k=1)).to_terms() == [{"builtin": "outlierness", "weight": -1.0, "k": 1}]
    assert P.expr("attrs.a * 2", normalize="minmax").to_terms() == [{"expr": "attrs.a * 2", "normalize": "minmax"}]
    assert (P.centrality() + P.degree()).normalized("none").to_terms() == [
        {"builtin": "centrality", "normalize": "none"},
        {"builtin": "degree", "normalize": "none"},
    ]
    assert P.centrality((3, 4)).to_terms() == [{"builtin": "centrality", "focus": [3, 4]}]
    assert P.mark_size() + P.centrality() + P.input_order() == P.mark_size() + P.centrality() + P.input_order()
    with pytest.raises(ValueError):
        P.attr("x", normalize="log")
    with pytest.raises(TypeError):
        P.attr("x") + 1  # type: ignore[operator]


def test_warm_start_follows_the_anchors() -> None:
    first = la.place([(50, 50), (60, 52)], ["one", "two"], canvas=(200, 200))
    assert first.placed[0].anchor == (50.0, 50.0)
    # the points moved by (30, 20): the previous result moves the labels along
    moved = la.place([(80, 70), (90, 72)], ["one", "two"], canvas=(200, 200), warm_start=first)
    for a, b in zip(first.placed, moved.placed):
        assert b.box.x == pytest.approx(a.box.x + 30) and b.box.y == pytest.approx(a.box.y + 20)


def test_warm_start_from_a_result() -> None:
    first = la.place([(50, 50), (60, 52)], ["one", "two"], canvas=(200, 200))
    again = la.place([(50, 50), (60, 52)], ["one", "two"], canvas=(200, 200), warm_start=first)
    assert again.problem["warm_start"]["placements"] == first.raw["placements"]
    assert [p.box for p in again.placements] == [p.box for p in first.placements]
    assert all(p.raw.get("displacement") == 0.0 for p in again.placed)


def test_pinned_labels_keep_their_boxes() -> None:
    names = ["one", "two", "three"]
    first = la.place([(50, 50), (60, 52), (120, 90)], names, canvas=(200, 200))
    # the view moved by (30, 20), and a more important point came in beside the labels
    pts = [(80, 70), (90, 72), (150, 110), (86, 60)]
    kw: Dict[str, Any] = dict(canvas=(200, 200), priority=[1, 1, 1, 9], warm_start=first)
    pinned = la.place(pts, names + ["new"], pin=True, **kw)
    assert pinned.problem["warm_start"]["pin"] is True
    assert pinned.stats["pinned"] == 3
    for a, b in zip(first.placements, pinned.placements):
        assert (b.box.x, b.box.y) == (a.box.x + 30, a.box.y + 20)
    # the builder's method, and no pin: nothing is counted
    built = la.Problem(canvas=(200, 200)).items(pts[:3], names).warm_start(first, pin=True)
    assert built.build()["warm_start"]["pin"] is True
    assert "pinned" not in la.place(pts, names + ["new"], **kw).stats
    # a pin without a warm start pins nothing
    assert la.place(pts[:3], names, canvas=(200, 200), pin=True).stats["pinned"] == 0
    # after a zoom: the labels keep their boxes, but give way to more important ones
    zoomed = la.place(pts, names + ["new"], pin="yield", **kw)
    assert zoomed.problem["warm_start"]["pin"] == "yield"
    assert zoomed.stats["pinned"] >= 2
    assert la.Problem(canvas=(200, 200)).items(pts[:3], names).warm_start(first, pin="yield").build()["warm_start"]["pin"] == "yield"


def test_builder_copy_is_independent() -> None:
    p = la.Problem(canvas=(10, 10)).item((1, 1), "a")
    q = p.copy().item((2, 2), "b").set(effort="low")
    assert len(p) == 1 and len(q) == 2
    assert "solver" not in p.build()
    assert repr(p) == "<Problem items=1 canvas=10×10>"


class Geometry:
    """What shapely's and GeoPandas' geometries have in common."""

    def __init__(self, type_: str, coordinates: Any) -> None:
        self.__geo_interface__ = {"type": type_, "coordinates": coordinates}


def test_areas_and_lines_take_geometries() -> None:
    ring = ((0, 0), (9, 0), (9, 9), (0, 9), (0, 0))
    hole = ((1, 1), (2, 1), (2, 2), (1, 1))
    small = ((20, 0), (21, 0), (21, 1), (20, 0))
    area = la.Area(Geometry("MultiPolygon", [(small,), (ring, hole)])).to_dict()
    assert area["polygon"] == [[0, 0], [9, 0], [9, 9], [0, 9]]
    assert area["holes"] == [[[1, 1], [2, 1], [2, 2]]]
    geojson = {"type": "Polygon", "coordinates": [[[0, 0, 5], [4, 0, 5], [4, 4, 5], [0, 0, 5]]]}
    assert la.Area(geojson).to_dict() == {"type": "area", "polygon": [[0, 0], [4, 0], [4, 4]]}
    line = la.Line(Geometry("MultiLineString", [((0, 0), (1, 0)), ((0, 0), (0, 5), (0, 9))]), width=2)
    assert line.to_dict()["points"] == [[0, 0], [0, 5], [0, 9]]
    assert la.Line(Geometry("LineString", ((0, 0), (1, 0)))).to_dict()["points"] == [[0, 0], [1, 0]]
    # a ring that does not repeat its first point keeps its last one
    assert la.Area(Geometry("Polygon", [ring[:-1], hole[:-1]])).to_dict() == area
    # features and collections, as make_valid() and intersection() return them
    parts = [Geometry(*g).__geo_interface__ for g in (("LineString", ring[:2]), ("Polygon", [small]), ("Polygon", [ring, hole]))]
    collection = {"type": "GeometryCollection", "geometries": [{"type": "GeometryCollection", "geometries": parts}]}
    assert la.Area(collection).to_dict() == area
    assert la.Line(collection).to_dict()["points"] == [[0, 0], [9, 0]]
    assert la.Area({"type": "Feature", "properties": {}, "geometry": collection}).to_dict() == area


@pytest.mark.parametrize(
    ("anchor", "message"),
    [
        (la.Area(Geometry("Point", (1, 2))), "an area needs a Polygon or MultiPolygon (got a Point)"),
        (la.Area(Geometry("Polygon", ())), "the geometry is empty"),
        (la.Area({"type": "Feature", "geometry": None}), "the geometry is empty"),
        (
            la.Area({"type": "GeometryCollection", "geometries": [{"type": "Point", "coordinates": (1, 2)}]}),
            "an area needs a Polygon or MultiPolygon (got a GeometryCollection without one)",
        ),
        (la.Line(Geometry("Polygon", ())), "a line needs a LineString or MultiLineString (got a Polygon)"),
        (la.Area(object()), "expected a list of (x, y) points or a geometry (got object)"),
        (la.Line([1, 2]), "expected a list of (x, y) points or a geometry (got list)"),
    ],
)
def test_a_bad_geometry_names_its_item(anchor: Any, message: str) -> None:
    with pytest.raises(la.ValidationError) as e:
        la.place([(1, 2), anchor], ["a", "b"])
    assert e.value.errors == [{"pointer": "/items/1/anchor", "code": "type", "message": message}]


def test_options_of_the_wrong_kind_are_named() -> None:
    for options, message in (
        ({"groups": True}, r"groups must be a sequence with one entry per item \(got True\)"),
        ({"required": "a"}, r"required must be one bool per item or the ids of the required items \(got 'a'\)"),
        ({"tiers": 2}, r"tiers must be one tier per item or a list of rules {where, tier} \(got 2\)"),
        ({"vector": {"class": "roads"}}, r"vector must be a list of layers \(got {'class': 'roads'}\)"),
        ({"mark": [3] * 99}, r"a mark must be a mark dict \(see la.Mark\) or a radius \(got .{60}\); one per item: marks"),
    ):
        with pytest.raises(TypeError, match=f"^{message}$"):
            la.place([(1, 2)], ["a"], **options)
    with pytest.raises(TypeError, match="item placement must be a sequence with one entry per item .got {'internal'"):
        la.place([(1, 2)], ["a"], item_placement={"internal": "prefer"})  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="transform needs 6 numbers .got {'scale': 2}"):
        la.place([(1, 2)], ["a"], transform={"scale": 2})  # type: ignore[arg-type]
