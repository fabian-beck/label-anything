"""The gallery (bench/gallery.py): its pictures solved and drawn, and the fragment of the page that shows them."""
from __future__ import annotations

import xml.etree.ElementTree as ET

from bench import gallery, picture
from bench.tests.test_motion import undelayed
from bench.common.jsonio import read_json, write_json
from bench.eval.tests.helpers import item, problem
from bench.solvers import greedy


def test_the_pictures_become_cards(tmp_path, monkeypatch):
    monkeypatch.setattr(gallery, "SECTIONS", (("Charts", (gallery.Fig("dots", "Dots & names: all placed", wide=True,
                                                                           live="scatter"),)),))
    monkeypatch.setattr(gallery, "SEQUENCES", (gallery.Fig("move", "Moving: one name follows"),))
    root = tmp_path / "problems" / gallery.SCENARIO
    write_json(root / "dots.json", problem([item("A", 50, 50), item("B", 120, 50)]))
    for k in range(5):
        write_json(root / "move" / f"f{k}.json", problem([item("A", 50 + 10 * k, 50)]))
    write_json(root / "move" / "sequence.json", {
        "name": "move", "frames": [{"file": f"f{k}.json", "t": 100 * k} for k in range(5)], "duration": 1000,
        "loop": "fade", "still": 2})
    write_json(root / "scenario.json", {
        "scenario": gallery.SCENARIO, "configs": [{"name": "dots", "files": {"problem": "dots.json"}}],
        "sequences": [{"name": "move", "manifest": "move/sequence.json"}]})
    solved = []

    def solve(p: dict) -> dict:
        solved.append(p)
        return greedy.solve(p)

    path = gallery.build(tmp_path / "out", solve, tmp_path / "problems", undelayed)
    data = read_json(path)
    html = data["slots"]["pictures"]
    assert html.count("<article class='case") == 2 and "<article class='case wide' id='dots'>" in html
    assert "<h4>Dots &amp; names: all placed</h4>" in html and html.count("<h2 class='grp'>") == 2
    assert html.count("/playground/#scatter'>Explore it in the playground</a>") == html.count("playground</a>") == 1
    # the code is folded under each: of a picture in both languages, of an animation in JavaScript
    assert html.count('<details class="code">') == 2 and html.count('data-choice="python"') == 1
    assert 'id="code-dots-python"' in html and 'id="code-move-javascript"' in html
    # every frame is solved, with the frame before as its warm start
    assert len(solved) == 6 and ["warm_start" in p for p in solved] == [False, False, True, True, True, True]
    assert solved[2]["warm_start"]["placements"][0]["id"] == "A"
    # the page gets one animation, and a still image for those who prefer no motion
    assert sorted(data["files"]) == ["img/dots.svg", "img/move-still.svg", "img/move.svg"]
    assert "data-still-at=\"0.2\"" in html and "media=\"(prefers-reduced-motion: reduce)\"" in html
    film, still = ((tmp_path / "out" / "img" / f).read_text(encoding="utf-8") for f in ("move.svg", "move-still.svg"))
    assert "<animateTransform" in film and "<animate" not in still
    # a picture is a self-contained vector image, without marks of issues or omitted items
    svg = (tmp_path / "out" / "img" / "dots.svg").read_text(encoding="utf-8")
    assert ET.fromstring(svg).get("viewBox") == "0 0 200 100" and "@font-face" in svg
    assert 'class="violations"' not in svg and 'class="unplaced' not in svg


def test_every_picture_has_a_name_and_a_title_of_its_own():
    figs = [f for _title, figs in gallery.SECTIONS for f in figs] + list(gallery.SEQUENCES)
    assert len({f.name for f in figs}) == len({f.title for f in figs}) == len(figs)


def test_a_picture_on_a_dark_canvas_has_light_text_over_a_dark_halo():
    p = problem([item("A", 50, 50), item("B", 120, 50)])
    p["canvas"]["background"] = "#0d1430"
    p["items"][1]["attrs"] = {"ink": "#8fabe0", "halo": "#102030"}
    svg = picture.picture_svg(p, greedy.solve(p), look="night")
    assert f'fill="{picture.NIGHT_TEXT}"' in svg and 'stroke="#0d1430"' in svg
    assert 'fill="#8fabe0"' in svg and 'stroke="#102030"' in svg
