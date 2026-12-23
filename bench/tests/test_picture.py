"""The Gallery's pictures (bench/picture.py) and the icons of composite labels in both renderers."""
from __future__ import annotations

import xml.etree.ElementTree as ET

import pytest

from bench import picture, render
from bench.eval.tests.helpers import item, omitted, placed, problem, result

SVG = "{http://www.w3.org/2000/svg}"


TEXT = {"lines": ["Alpha"], "baseline_offsets": [8.0], "line_widths": [28.0], "font_size": 10}


def _marks(svg: str) -> list[ET.Element]:
    return list(ET.fromstring(svg).find(f"{SVG}g[@class='marks']"))


def test_a_picture_shows_marks_leaders_and_labels_only():
    p = problem([item("A", 50, 50), item("B", 120, 50)])
    p["items"][0]["attrs"] = {"color": "#e34948"}
    res = result([placed("A", 60, 45, text=TEXT, leader={"points": [[54, 50], [60, 50]]}), omitted("B")])
    svg = picture.picture_svg(p, res, title="A & B")
    assert "A &amp; B" in svg and "@font-face" in svg
    # the omitted item keeps its mark and gets no ×; nothing marks an issue
    assert len(_marks(svg)) == 2 and 'class="violations"' not in svg and 'class="unplaced' not in svg
    assert "#e34948" in svg and picture.MARK in svg and svg.count("<polyline") == 1
    # ranking: the mark without a label fades, and lies below the others
    ranked = _marks(picture.picture_svg(p, res, look="ranking"))
    assert picture.FADED in ET.tostring(ranked[0], "unicode") and "#e34948" in ET.tostring(ranked[1], "unicode")
    # photo: the leader has a light casing, which shows on any image
    assert picture.picture_svg(p, res, look="photo").count("<polyline") == 2
    with pytest.raises(ValueError, match="look 'loud'"):
        picture.picture_svg(p, res, look="loud")


def test_a_map_symbol_is_a_badge():
    p = problem([item("A", 50, 50)])
    p["items"][0]["attrs"] = {"color": "#2a78d6", "icon": "museum"}
    (disc, glyph) = _marks(picture.picture_svg(p, result([])))
    assert disc.tag == f"{SVG}circle" and glyph.get("d") == picture.GLYPHS["museum"][1]


def test_white_text_only_where_it_reads():
    assert picture.reads_white("#4a3aa7") and picture.reads_white("#008300")
    assert not picture.reads_white("#eda100") and not picture.reads_white("#cddef2")


@pytest.mark.parametrize("shape, tag", [("circle", "circle"), ("rect", "rect")])
def test_the_icon_of_a_label_is_the_symbol_of_its_item(shape, tag):
    """Once a grey square, whatever the icon: on a map of points of interest it looked like a mistake."""
    p = problem([item("A", 50, 50)])
    p["items"][0]["attrs"] = {"color": "#008300"}
    p["items"][0]["label"] = {"type": "composite", "parts": [
        {"type": "icon", "width": 10, "height": 10, "shape": shape}, {"type": "text", "text": "Alpha"}]}
    res = result([placed("A", 60, 45, w=40, parts=[{"type": "icon", "box": {"x": 60, "y": 45, "w": 10, "h": 10}}])])
    for svg in (picture.picture_svg(p, res), render.render_svg(p, res), render.standalone_svg(p, res)):
        colored = [e.tag for e in ET.fromstring(svg).iter() if e.get("fill") == "#008300"]
        assert len(colored) == 2 and colored[1] == SVG + tag  # the mark of the item, and the icon like it
