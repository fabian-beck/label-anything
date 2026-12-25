"""The code under the Gallery's pictures (bench/excerpt.py): run with its data, it makes the problem it was made from."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import types

import pytest

from bench import excerpt, gallery
from bench.common import paths
from bench.common.jsonio import read_json
from bench.eval.tests.helpers import item, problem

BUILT = paths.PROBLEMS / gallery.SCENARIO
FIGS = [f for _title, figs in gallery.SECTIONS for f in figs]


def sample() -> dict:
    p = problem([item("A", 50, 50), item("B", 120, 50)])
    p["items"] += [{"id": "Sea", "anchor": {"type": "area", "polygon": [[0, 0], [9, 0], [9, 9]]},
                    "label": {"type": "text", "text": "Sea", "font": {"size": 14}}}]
    p["items"][0]["attrs"] = {"color": "#e34948", "size": 3}
    p["items"][1]["attrs"] = {"color": "#2a78d6", "size": 5}
    p["priority"] = {"terms": [{"attr": "size"}]}
    p["obstacles"] = {"svg": {"source": "<svg/>", "classes": [{"class": "text", "selector": ".t"}]},
                      "vector": [{"class": "lines", "polylines": [[[0, 0], [5, 5]]], "width": w} for w in (1.0, 2.5)]
                      + [{"class": "nodes", "circles": [[1, 2, 3], [4, 5, 6]]}]}
    return p


def run_python(code: str, data: dict) -> dict:
    seen = []
    engine = types.ModuleType("label_anything")
    engine.place_problem = seen.append
    before = sys.modules.get("label_anything")
    sys.modules["label_anything"] = engine
    try:
        exec(compile(code, "excerpt", "exec"), dict(data))  # noqa: S102
    finally:
        if before is None:
            del sys.modules["label_anything"]
        else:
            sys.modules["label_anything"] = before
    return seen[0]


def run_javascript(code: str, data: dict) -> dict:
    head = 'import { place } from "@label-anything/core";'
    assert head in code
    lines = [f"const {k} = {json.dumps(v)};" for k, v in data.items()]
    script = "\n".join(["const place = (p) => console.log(JSON.stringify(p));", *lines, code.replace(head, "")])
    return json.loads(subprocess.run(["node", "--input-type=module", "-"], input=script, capture_output=True, text=True,
                                     check=True).stdout)


def same(made: dict, p: dict) -> None:
    want = excerpt._abridged(p)
    order = lambda rows: sorted(rows, key=lambda r: json.dumps(r, sort_keys=True))  # noqa: E731 (grouped by kind)
    for q in (made, want):
        q["items"] = order(q["items"])
        if "vector" in q.get("obstacles", {}):
            q["obstacles"] = {**q["obstacles"], "vector": order(q["obstacles"]["vector"])}
    assert made == want


RUN = {"python": run_python, "javascript": run_javascript}
LANGUAGES = [pytest.param("python"), pytest.param("javascript", marks=pytest.mark.skipif(
    not shutil.which("node"), reason="needs node"))]


@pytest.mark.parametrize("language", LANGUAGES)
def test_the_code_makes_its_problem(language):
    code, data = excerpt.excerpt(sample(), language)
    same(RUN[language](code, data), sample())
    assert list(data) == ["points", "areas", "background", "edges", "nodes"]
    assert "color" not in code and "2 records" in code


@pytest.mark.skipif(not (BUILT / "scenario.json").is_file(), reason="needs the problems of scenario 13")
@pytest.mark.parametrize("language", LANGUAGES)
@pytest.mark.parametrize("fig", FIGS, ids=lambda f: f.name)
def test_the_code_of_every_picture(fig, language):
    path = BUILT / f"{fig.name}.json"
    if not path.is_file():
        pytest.skip("not built")
    code, data = excerpt.excerpt(read_json(path), language, fig.data)
    same(RUN[language](code, data), read_json(path))
    assert set(fig.data) <= set(data)  # every name is used
    assert len(code) < 6000 and max(map(len, code.splitlines())) < 260


def test_the_code_of_an_animation_solves_and_draws():
    code = excerpt.motion_excerpt(sample(), ("nodes_of_it",))
    assert "warm_start: result," in code and "motion.target(result);" in code
    assert "new Map(nodes_of_it.map((d) => [d.id, [d.x, d.y]]))" in code
