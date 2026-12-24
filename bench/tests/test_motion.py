"""The Gallery's animations (bench/motion.py): the tracks of their elements, and a sequence as one animated SVG."""
from __future__ import annotations

import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest

from bench import motion
from bench.eval.tests.helpers import item, problem
from bench.solvers import greedy

SVG = "{http://www.w3.org/2000/svg}"


def undelayed(job: dict) -> list[list[dict]]:
    """In place of bench/motion.mjs, which needs the built JavaScript packages: every label at the place of the latest
    result, from its point."""
    n = round(job["duration"] / 1000 * job["fps"])
    out = []
    for i in range(n + 1):
        last = [s for s in job["solves"] if s["t"] <= i * job["duration"] / n + 1e-6][-1]
        now = lambda p: np.subtract(job["anchors"][p["id"]][i],  # noqa: E731
                                    job["anchors"][p["id"]][round(last["t"] / job["duration"] * n)])
        out.append([{"id": p["id"], "text": p["text"], "opacity": 1, "leader": None, "line": 1,
                     "box": [p["box"]["x"] + now(p)[0], p["box"]["y"] + now(p)[1]]}
                    for p in last["result"]["placements"] if p["placed"]])
    return out


def _sequence(loop: str, xs: list[float], **more) -> tuple[dict, list[dict], list[dict]]:
    problems = [problem([item("A", x, 50), item("B", 150, 80)]) for x in xs]
    results = [greedy.solve(p) for p in problems]
    for p, r in zip(problems, results):  # as the engine reports them; the reference solvers do not
        at = {it["id"]: [it["anchor"]["x"], it["anchor"]["y"]] for it in p["items"]}
        for q in r["placements"]:
            q["anchor"] = at[q["id"]]
    man = {"name": "move", "duration": 1000, "loop": loop, "still": 0,
           "frames": [{"file": "", "t": 100 * k} for k in range(len(xs))], **more}
    return man, problems, results


def _keys(el: ET.Element) -> list[tuple[float, list[float]]]:
    times = [float(t) for t in el.get("keyTimes").split(";")]
    values = [[float(c) for c in v.replace(",", " ").split()] for v in el.get("values").split(";")]
    assert len(times) == len(values) and times[0] == 0 and times[-1] == 1 and times == sorted(times)
    return list(zip(times, values))


def test_a_track_has_the_keys_it_needs():
    v = np.array([[0.0], [1.0], [2.0], [3.0], [3.0], [3.0]])
    assert motion.keys(v, 0.1) == [0, 3, 5]
    assert motion.keys(v, 5.0) == [0, 5]


def test_a_track_jumps_while_nothing_is_shown():
    clock = motion.Clock(1000)
    first, second = np.full((5, 2), 10.0), np.full((6, 2), 90.0)
    t = clock.track([(0, first), (20, second)])
    k = next(k for k in range(1, len(t)) if t[k][1][0] != t[k - 1][1][0])
    assert t[k][0] == t[k - 1][0] and 4 / clock.n < t[k][0] < 20 / clock.n
    assert t[0][0] == 0 and t[-1][0] == 1
    # what does not move has no animation
    assert clock.animate("transform", clock.track([(0, first)]), str) == ""


def test_marks_and_labels_move_on_and_come_back():
    man, problems, results = _sequence("seamless", [40, 60, 80, 60])
    root = ET.fromstring(motion.motion_svg(man, Path("."), problems, results, "Moving", move=undelayed))
    a, b = root.findall(f".//{SVG}g[@class='marks']/{SVG}circle")
    path = _keys(a.find(f"{SVG}animateTransform"))
    assert path[0][1] == path[-1][1] == [40, 50] and max(v[0] for _t, v in path) == 80
    assert b.find(f"{SVG}animateTransform") is None and b.get("transform") == "translate(150 80)"
    labels = root.findall(f".//{SVG}g[@class='labels']/{SVG}g")
    assert len(labels) == 2 and "".join(labels[0].itertext()).strip() == "A"
    # its fonts and rules are its own, so that a page can hold several
    assert root.get("class") == "la-move" and ".la-move text" in root.find(f"{SVG}style").text


def test_a_sequence_that_ends_elsewhere_fades():
    man, problems, results = _sequence("fade", [40, 60, 80])
    root = ET.fromstring(motion.motion_svg(man, Path("."), problems, results, move=undelayed))
    fade = _keys(root.find(f"{SVG}g/{SVG}animate"))
    assert [v[0] for _t, v in fade] == [0, 1, 1, 0]
    assert _keys(root.find(f".//{SVG}circle/{SVG}animateTransform"))[-1][1] == [80, 50]


def test_the_map_moves_with_its_points(tmp_path):
    (tmp_path / "map.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">'
                                      '<path d="M0 0 L9 9 Z" stroke="#000000"/></svg>', encoding="utf-8")
    man, problems, results = _sequence("fade", [40, 40, 40], backdrop="map.svg")
    del problems[2]["items"][1]  # out of the canvas in the last frame, still on the map
    results[2]["placements"] = [p for p in results[2]["placements"] if p["id"] == "A"]
    for f, view in zip(man["frames"], ([1, 0, 0], [1.5, -20, -25], [2, -40, -50])):
        f["view"] = view
    root = ET.fromstring(motion.motion_svg(man, tmp_path, problems, results, look="ranking", move=undelayed))
    ground = root.find(f".//{SVG}g[@class='backdrop']")
    assert _keys(ground.find(f"{SVG}animateTransform"))[-1][1] == [-40, -50]
    assert _keys(ground.find(f"{SVG}g/{SVG}animateTransform"))[-1][1] == [2]
    b = root.findall(f".//{SVG}g[@class='marks']/{SVG}circle")
    assert any(m.find(f"{SVG}animateTransform") is not None for m in b)


BUILT = Path(motion.__file__).resolve().parents[1] / "bindings" / "js-extras" / "dist" / "motion.js"


@pytest.mark.skipif(not BUILT.is_file() or not shutil.which("node"), reason="needs npm ci && npm run build")
def test_the_labels_are_drawn_by_label_motion():
    man, problems, results = _sequence("seamless", [40, 60, 80, 60])
    seen = []

    def move(job):
        seen.extend(motion.label_motion(job))
        return seen

    motion.motion_svg(man, Path("."), problems, results, move=move)
    assert len(seen) == 31 and all({p["id"] for p in frame} == {"A", "B"} for frame in seen)
    assert seen[0][0]["box"] == pytest.approx(seen[-1][0]["box"], abs=0.5)
