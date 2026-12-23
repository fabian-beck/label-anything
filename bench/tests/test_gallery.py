"""The gallery (bench/gallery.py): figures drawn from a run or solved, a run's comparisons and frames, and the
cards of the Gallery page they become (bench/page.py)."""
from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

from bench import gallery, page, run
from bench.common import paths
from bench.common.jsonio import read_json, write_json
from bench.eval.tests.helpers import item, problem
from bench.solvers import greedy

SECTIONS = (
    gallery.Section("tests", "Test figures", "two of them", "A lede with <code>markup</code>.", (
        gallery.Fig("03-gapminder/y2005-vector", "Bubbles & labels: {placed} of {total}",
                    "Captions are HTML; {leaders} leaders.", wide=True),
        gallery.Fig("03-gapminder/not-built", "Never shown", "This problem was not built."),
    )),
    gallery.Section("weak", "Limitations", "", "", (
        gallery.Fig("03-gapminder/y2005-vector", "Again, as a limit", "{omitted} omitted.", limit=True),
    )),
)


def _problems(root: Path) -> Path:
    sc = root / "03-gapminder"
    write_json(sc / "y2005-vector.json", problem([item("A", 50, 50), item("B", 120, 50), item("C", 160, 70)]))
    write_json(sc / "scenario.json", {"scenario": "03-gapminder", "title": "tiny",
                                      "configs": [{"name": "y2005-vector", "quick": True, "n_items": 3,
                                                   "files": {"problem": "y2005-vector.json"}}]})
    return root


def _solve(problem_path: Path, result_path: Path) -> dict:
    res = greedy.solve(read_json(problem_path))
    write_json(result_path, res)
    return res


def test_gallery_from_a_run(tmp_path, monkeypatch):
    monkeypatch.chdir(paths.REPO)
    monkeypatch.setattr(gallery, "COMPARISONS", (("03-gapminder", "y2005-vector", "Identical bubbles."),))
    problems = _problems(tmp_path / "problems")
    rep = tmp_path / "rep"
    ext = f"rust={sys.executable} -m bench.solvers.greedy {{problem}} -o {{result}}"
    assert run.main(["--problems", str(problems), "--out", str(rep), "--solver", ext, "--solver", "greedy",
                     "--solver", "naive", "--runs", "1"]) == 0
    out = rep / "gallery"
    assert gallery.build(out, _solve, problems, rep, SECTIONS, log=lambda m: None) == 0
    data = read_json(out / "gallery.json")
    # the sections with their captions formatted with the figures' numbers; a figure not built is left out
    (sec, weak) = data["sections"]
    assert (sec["id"], sec["title"], sec["lede"]) == ("tests", "Test figures", "A lede with <code>markup</code>.")
    (f,) = sec["figures"]
    assert (f["title"], f["text"], f["wide"]) == ("Bubbles & labels: 3 of 3", "Captions are HTML; 0 leaders.", True)
    assert weak["figures"][0]["text"] == "0 omitted." and weak["figures"][0]["limit"]
    fig = data["figures"]["03-gapminder/y2005-vector"]
    assert (fig["placed"], fig["total"], fig["hard_violations"]) == (3, 3, 0)
    assert fig["settings"]["items"] == 3 and fig["reasons"] == {}
    assert ["3 of 3 placed", ""] in fig["chips"] and ["no hard violations", "ok"] in fig["chips"]
    assert fig["settings_json"].startswith("{") and '"items": 3' in fig["settings_json"]
    # one vector image: the page shows it at the canvas size, the viewer zooms into the same file
    assert fig["img"] == fig["full"] == "img/03-gapminder__y2005-vector.svg" and fig["size"] == [200, 100]
    # a picture for the Gallery: no marks of issues, no × of omitted items
    pic = (out / fig["img"]).read_text(encoding="utf-8")
    assert 'class="violations"' not in pic and 'class="unplaced' not in pic
    assert fig["full_size"] == [round(200 * gallery.ZOOM), round(100 * gallery.ZOOM)]
    root = ET.parse(out / fig["img"]).getroot()
    assert root.get("viewBox") == "0 0 200 100" and "@font-face" in (out / fig["img"]).read_text(encoding="utf-8")
    # the figure shows the run's result: it is Label Anything's drawing of the problem; the other solvers are
    # drawn the same way, with the caption where one is written
    assert fig["in_run"]
    (cmp,) = data["comparisons"]
    assert [c["solver"] for c in cmp["cells"]] == ["rust", "greedy", "naive"] and "Identical bubbles" in cmp["text"]
    assert [c["img"] for c in cmp["cells"]] == [fig["img"]] + [f"img/cmp/{s}/03-gapminder__y2005-vector.svg"
                                                             for s in ("greedy", "naive")]
    assert all((out / c["img"]).exists() and c["full"] == c["img"] for c in cmp["cells"])
    # no page of its own: the run's page.json holds the card of the figure, which unfolds into the comparison
    assert not (out / "index.html").exists() and not (rep / "index.html").exists()
    pj = read_json(rep / "page.json")
    g = pj["slots"]["gallery"]
    assert "Bubbles &amp; labels: 3 of 3" in g and "0 leaders" in g and "Identical bubbles" in g
    assert g.count("<article class='case") == 1 and "<article class='case wide' id='03-gapminder--y2005-vector'>" in g
    assert "Problem settings" in g and "href='#bench-charts'" in g
    assert "<b>Compare with the 2 other methods</b>" in g and g.count("<figure class='card") == 3
    assert g.count('src="la-bench:gallery/img/cmp/') == 2
    assert g.count('src="la-bench:gallery/img/03-gapminder__y2005-vector.svg"') == 2   # the card and the comparison
    assert (f'data-w="{fig["full_size"][0]}" data-h="{fig["full_size"][1]}" data-bw="200" data-vector="1"' in g)
    assert sorted(pj["files"]) == sorted(f"gallery/{c['img']}" for c in cmp["cells"])
    # the home page's strip links to the card
    assert "href='la-bench-page:#03-gapminder--y2005-vector'" in pj["slots"]["teaser"]


def test_figures_outside_the_run_need_an_engine(tmp_path, monkeypatch):
    monkeypatch.chdir(paths.REPO)
    problems = _problems(tmp_path / "problems")
    rep = tmp_path / "rep"
    assert run.main(["--problems", str(problems), "--out", str(rep), "--solver", "greedy", "--runs", "1"]) == 0
    out = rep / "gallery"
    logs = []
    # without an engine the figure is left out; the run's problems are drawn all the same
    assert gallery.build(out, None, problems, rep, SECTIONS, log=logs.append) == 0
    assert read_json(out / "gallery.json")["figures"] == {} and "no engine given" in logs[0]
    # with one it is solved here: a card of Label Anything's result next to the run's
    assert gallery.build(out, _solve, problems, rep, SECTIONS, log=lambda m: None) == 0
    data = read_json(out / "gallery.json")
    fig = data["figures"]["03-gapminder/y2005-vector"]
    assert not fig["in_run"] and (out / fig["img"]).exists()
    assert gallery.figure_keys(SECTIONS) == ["03-gapminder/y2005-vector", "03-gapminder/not-built"]


def test_stability_frames(tmp_path):
    rep = tmp_path / "rep"
    imgs = []
    for k in (0, 15, 29):
        p = rep / "img" / "rust" / "11-stability" / "zoom" / f"frame{k:03d}.png"
        p.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (40, 30), "white").save(p)
        imgs.append(str(p.relative_to(rep)))
    steps = [{"step": "zoom_in", "flip_rate": 0.25}] * 19 + [{"step": "pan", "flip_rate": 0.05}] * 10
    report = {"sequences": [
        {"solver": "naive", "scenario": "11-stability", "sequence": "zoom", "skipped": "frame 0: too large"},
        {"solver": "rust", "scenario": "11-stability", "sequence": "zoom", "images": imgs, "frames": [{}] * 30,
         "metrics": {"steps": steps, "frames": 30, "displacement_mean_px": 4.0, "displacement_median_px": 3.0,
                     "flip_rate": 0.18, "nesting_rate": 0.5, "nesting_fraction_mean": 0.8, "added_total": 7,
                     "removed_total": 9}}]}
    st = gallery.stability(rep, report, tmp_path / "out")
    assert [f["frame"] for f in st["frames"]] == [1, 16, 30]
    assert all(f["full"] == f["img"] for f in st["frames"])  # frames are zoomed as the run rendered them
    assert (st["zoom_steps"], st["pan_steps"], st["flips_zoom"], st["flips_pan"]) == (19, 10, 0.25, 0.05)
    assert all((tmp_path / "out" / f["img"]).exists() for f in st["frames"])
    st.update(gallery.stability_text(st))
    assert ["side changes per zoom step: 25%", "bad"] in st["chips"]
    assert ["80% of labels retained per zoom-in step", ""] in st["chips"]
    assert "25% of the labels still change sides" in st["text"] and st["title"].startswith("Zooming")
    own = gallery.stability(rep, report, tmp_path / "own", sequence=gallery.Seq("11-stability/zoom", "A title", "Text."))
    assert (own | gallery.stability_text(own))["title"] == "A title"  # the page's own sequences have theirs
    assert gallery.stability(rep, report, tmp_path / "own", sequence=gallery.Seq("13-gallery/zoom", "", "")) is None
    html = page.sequence_case_html(report, "zoom", st, rep, page.Pick(["naive", "rust"]))
    assert "frame 30 of 30" in html and html.count('src="la-bench:gallery/img/seq/zoom/') == 3
    assert "<h4>Zooming and panning an airport map</h4>" in html and "id='seq-zoom'" in html
    # unfolded: every method's frames as the run drew them, or why it has none, and the measures
    assert "<b>Compare with the other method</b>" in html and "Not applicable: frame 0: too large" in html
    assert html.count('src="la-bench:img/rust/11-stability/zoom/frame') == 3 and "<td>30</td>" in html


def test_the_sections_of_the_page():
    """Charts first and maps after the other kinds of data; one map of Monaco; every figure is a picture of its own."""
    ids = [sec.id for sec in gallery.SECTIONS]
    assert ids == [cid for cid, *_x in page.CHAPTERS if cid != "scale"]
    assert ids[0] == "charts" and ids.index("maps") > ids.index("graphs") > ids.index("images")
    keys = [f.key for sec in gallery.SECTIONS for f in sec.figs]
    assert len(keys) == len(set(keys)) and sum("monaco" in k for k in keys) == 1
    titles = [f.title for sec in gallery.SECTIONS for f in sec.figs] + [q.title for q in gallery.SEQUENCES]
    assert len(titles) == len(set(titles)) and not any("{" in t for t in titles)


def test_a_run_with_the_gallery_has_its_figures_and_sequences(tmp_path):
    seqs = [{"name": n, "manifest": f"{n}/sequence.json", "quick": False} for n in ("zoom", "other")]
    configs = [{"name": n, "files": {"problem": f"{n}.json"}} for n in ("bubbles", "other")]
    write_json(tmp_path / "13-gallery" / "scenario.json",
               {"scenario": "13-gallery", "title": "Pictures", "configs": configs, "sequences": seqs})
    assert run.discover(tmp_path, "quick", None) == ([], [])
    also = frozenset(gallery.figure_keys() + gallery.sequence_keys())
    problems, sequences = run.discover(tmp_path, "quick", None, also)
    assert [p["config"] for p in problems] == ["bubbles"] and [q["name"] for q in sequences] == ["zoom"]
    assert [len(x) for x in run.discover(tmp_path, "full", None)] == [2, 2]


def test_missing_run_parts_are_left_out(tmp_path):
    assert gallery.comparisons(tmp_path, {"results": []}, tmp_path / "out") == []
    assert gallery.stability(tmp_path, {"sequences": []}, tmp_path / "out") is None
    assert gallery.problem_files(tmp_path, "03-gapminder/y2005-vector") is None


def test_split_word_follows_the_break_rules():
    t = "uimanager.UIImplementationProvider"
    # "UI·Implementation" is an acronym break, "Implementat|ion" breaks inside a word
    assert gallery.split_word({"lines": ["uimanager.UI", "Implementat", "ionProvider"]}, t)
    assert not gallery.split_word({"lines": ["uimanager.UI", "ImplementationProvider"]}, t)
    assert not gallery.split_word({"lines": ["uimanager.UIView", "OperationQueue"]}, "uimanager.UIViewOperationQueue")
    assert not gallery.split_word({"lines": ["Hong Kong,", "China"]}, "Hong Kong, China")
    assert gallery.split_word({"lines": ["Mytili", "ni"]}, "Mytilini")
    # the rules are those of the text measurement (bench/common/text.py): numbers and "::" keep together
    assert gallery.split_word({"lines": ["pi is 3.", "14"]}, "pi is 3.14")
    assert not gallery.split_word({"lines": ["pi is", "3.14"]}, "pi is 3.14")
    assert gallery.split_word({"lines": ["std:", ":vec"]}, "std::vec")
    assert not gallery.split_word({"lines": ["std::", "vec"]}, "std::vec")
    assert not gallery.split_word({"lines": ["a b", "a b"]}, "a b a b")
    assert not gallery.split_word({"lines": ["org.exa…", "Foo"]}, "org.example.Foo")  # truncated
