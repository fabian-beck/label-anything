"""The comparison's cache of the other tools' results (bench/compare/cache.py): what is reused, what is solved again."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pytest

from bench.baselines import BASELINES, Baseline
from bench.common import paths
from bench.common.jsonio import read_json, write_json
from bench.compare import cache, page, run
from bench.compare.tests import stand_in
from bench.compare.tests.test_compare import _engine, _tiny


@pytest.fixture
def tool(monkeypatch):
    """The stand-in tool as the run's only other tool, besides the engine: two methods, avoiding the obstacles and
    ignoring them."""
    monkeypatch.chdir(paths.REPO)
    for k in run.THREADS:
        monkeypatch.setenv(k, os.environ.get(k, ""))
    monkeypatch.setitem(BASELINES, "stand-in", Baseline("stand-in", "bench.compare.tests.stand_in", "none"))
    monkeypatch.setattr(run, "METHODS", ("rust", "stand-in", "stand-in-ignore"))
    monkeypatch.setattr(run, "OBSTACLE_TOOLS", ("stand-in",))
    monkeypatch.setattr(page, "OBSTACLE_TOOLS", ("stand-in",))
    monkeypatch.setattr(stand_in, "MISSING", None)
    stand_in.SOLVES.clear()
    cache.tool_inputs.cache_clear()
    yield stand_in.SOLVES
    cache.tool_inputs.cache_clear()


def _run(tmp_path: Path, *more: str) -> tuple[int, dict]:
    args = ["--problems", str(tmp_path / "problems"), "--out", str(tmp_path / "out"), "--engine",
            str(_engine(tmp_path)), "--runs", "2", "--cache", str(tmp_path / "cache"), *more]
    code = run.main(args)
    return code, read_json(tmp_path / "out" / "results.json")


def _plan(tmp_path: Path, capsys, *more: str) -> str:
    """The tools ``plan`` names (what each reuses and solves, and why, in ``capsys``'s ``last_err``)."""
    capsys.readouterr()
    assert run.plan_main(["--problems", str(tmp_path / "problems"), "--runs", "2", "--cache",
                          str(tmp_path / "cache"), *more]) == 0
    out = capsys.readouterr()
    capsys.last_err = out.err
    return out.out.strip()


def _rows(rep: dict, method: str) -> list[dict]:
    return [r for r in rep["results"] if r["method"] == method]


def test_a_tool_is_solved_once_then_reused(tool, tmp_path, capsys):
    _tiny(tmp_path / "problems")
    assert _plan(tmp_path, capsys) == "stand-in"
    assert "stand-in-ignore" in capsys.last_err  # each method has its own entries; the tool is named once
    code, first = _run(tmp_path)
    # each method warmed up and timed twice, the tool told the obstacles or not
    assert code == 0 and tool == ["hard"] * 3 + ["ignore"] * 3
    (row,) = _rows(first, "stand-in")
    (other,) = _rows(first, "stand-in-ignore")
    assert "measured" not in row and row["tool"]["soft"] == "hard" and other["tool"]["soft"] == "ignore"
    assert row["tool"]["name"] == other["tool"]["name"] == "stand-in" and "tried" not in row["tool"]
    entry = read_json(tmp_path / "cache" / "stand-in" / "charts__tiny.json")
    assert entry["version"] == "1.0" and "soft" not in entry and "trials" not in entry
    assert read_json(tmp_path / "cache" / "stand-in-ignore" / "charts__tiny.json")["key"] != entry["key"]
    assert first["versions"] == {"stand-in": "1.0", "stand-in-ignore": "1.0"}

    tool.clear()
    assert _plan(tmp_path, capsys) == ""
    code, again = _run(tmp_path)
    assert code == 0 and tool == []  # nothing solved: the engine is, the tool is not
    (kept,) = _rows(again, "stand-in")
    assert kept["measured"]["commit"] == first["commit"] and kept["measured"]["generated_at"] == first["generated_at"]
    assert {k: v for k, v in kept.items() if k != "measured"} == row  # the same row, scored again
    assert "measured" in _rows(again, "stand-in-ignore")[0]
    assert _rows(again, "rust")[0].get("measured") is None
    assert again["versions"] == {"stand-in": "1.0", "stand-in-ignore": "1.0"}
    text = re.sub("<[^>]+>", "", page.run_html(page.Run(again)))
    assert "It took over 2 results of the other tools, with their times, from earlier runs" in text
    assert "taken over" not in page.run_html(page.Run(first)) and "took over" not in page.run_html(page.Run(first))


def test_what_is_solved_again(tool, tmp_path, capsys):
    root = _tiny(tmp_path / "problems")
    assert _run(tmp_path)[0] == 0
    # another problem: solved again
    f = root / "charts" / "tiny.json"
    pr = read_json(f)
    pr["items"][0]["priority"] = 5
    write_json(f, pr)
    assert _plan(tmp_path, capsys) == "stand-in"
    assert _run(tmp_path)[0] == 0
    assert _plan(tmp_path, capsys) == ""
    # another number of timed solves, or --fresh: solved again
    assert _plan(tmp_path, capsys, "--runs", "3") == "stand-in" and "changed: 1" in capsys.last_err
    assert _plan(tmp_path, capsys, "--fresh") == "stand-in" and "fresh run: 1" in capsys.last_err
    # one method's entry gone, or written by another format: that method alone is solved again
    (tmp_path / "cache" / "stand-in-ignore" / "charts__tiny.json").unlink()
    e = tmp_path / "cache" / "stand-in" / "charts__tiny.json"
    assert _plan(tmp_path, capsys) == "stand-in" and "not solved before: 1" in capsys.last_err
    tool.clear()
    assert _run(tmp_path)[0] == 0 and tool == ["ignore"] * 3
    entry = json.loads(e.read_text(encoding="utf-8"))
    e.write_text(json.dumps({**entry, "format": 1}), encoding="utf-8")
    tool.clear()
    assert _run(tmp_path)[0] == 0 and tool == ["hard"] * 3 and read_json(e)["format"] == cache.FORMAT


def test_a_tool_needs_no_toolchain_while_nothing_changed(tool, tmp_path, monkeypatch):
    root = _tiny(tmp_path / "problems")
    assert _run(tmp_path)[0] == 0
    monkeypatch.setattr(stand_in, "MISSING", "not installed")
    code, rep = _run(tmp_path, "--require-tools")  # everything reused: the tool need not be there
    assert code == 0 and rep["missing"] == {} and "measured" in _rows(rep, "stand-in")[0]
    f = root / "charts" / "tiny.json"
    write_json(f, {**read_json(f), "canvas": {"width": 300, "height": 200}})
    with pytest.raises(SystemExit, match="not installed"):  # something to solve: it must be there
        _run(tmp_path, "--require-tools")


def test_unsupported_is_kept_and_errors_are_not(tool, tmp_path, monkeypatch):
    from bench.baselines import Unsupported

    _tiny(tmp_path / "problems")

    def unsupported(*_a, **_k):
        stand_in.SOLVES.append("n/a")
        raise Unsupported("cannot do this")

    monkeypatch.setattr(stand_in, "solve", unsupported)
    code, rep = _run(tmp_path)
    assert code == 0 and _rows(rep, "stand-in")[0]["skipped"] == "cannot do this"
    tool.clear()
    code, rep = _run(tmp_path)
    assert tool == [] and _rows(rep, "stand-in")[0]["skipped"] == "cannot do this"
    assert "measured" in _rows(rep, "stand-in")[0]

    def broken(*_a, **_k):
        raise RuntimeError("crashed")

    monkeypatch.setattr(stand_in, "solve", broken)
    code, rep = _run(tmp_path, "--fresh")
    assert code == 1 and "crashed" in _rows(rep, "stand-in")[0]["error"]
    # an error is not kept: the entry is still the one before, and the next run tries again
    assert read_json(tmp_path / "cache" / "stand-in" / "charts__tiny.json")["skipped"] == "cannot do this"


def test_entries_of_tools_and_problems_no_longer_compared_are_removed(tool, tmp_path):
    _tiny(tmp_path / "problems")
    old = tmp_path / "cache" / "gone" / "charts__tiny.json"
    old.parent.mkdir(parents=True)
    old.write_text("{}", encoding="utf-8")
    assert _run(tmp_path)[0] == 0
    assert not old.exists() and (tmp_path / "cache" / "stand-in" / "charts__tiny.json").is_file()


def test_the_key_of_a_tool():
    adjust = dict(cache.tool_inputs("adjusttext"))
    assert "bench/baselines/adjusttext_baseline.py" in adjust and "bench/baselines/scene.py" in adjust
    assert "bench/eval/classes.py" in adjust and "bench/eval/priority.py" in adjust  # the adapter uses them
    assert "bench/eval/metrics.py" not in adjust  # the scoring is done again in every run
    assert not any(k.endswith("__init__.py") for k in adjust)
    assert "bench/baselines/ggrepel.R" in dict(cache.tool_inputs("ggrepel"))
    assert "bench/baselines/install-qgis.sh" in dict(cache.tool_inputs("qgis"))
    # the shared pins count for both Python tools, each one's own package only for itself
    text, adj = cache.pip_pins(("textalloc",)), cache.pip_pins(("adjustText",))
    assert any(p.startswith("textalloc==") for p in text) and not any(p.startswith("adjustText==") for p in text)
    assert any(p.startswith("adjustText==") for p in adj) and not any(p.startswith("textalloc==") for p in adj)
    assert any(p.startswith("matplotlib==") for p in text) and any(p.startswith("matplotlib==") for p in adj)
    # a Node tool's packages, with their dependencies (peer ones too), and no other tool's
    d3fc = " ".join(cache.npm_pins(("@d3fc/d3fc-label-layout",)))
    assert "node_modules/d3-selection " in d3fc and "node_modules/echarts " not in d3fc
    assert "node_modules/echarts " not in " ".join(cache.npm_pins(("maplibre-gl", "playwright-core")))
    # every tool has a key, without its toolchain installed
    for name in BASELINES:
        assert cache.tool_inputs(name)
    # a tool's two methods have keys of their own: the same tool, told the obstacles or not
    f = paths.REPO / "bench" / "compare" / "tests" / "stand_in.py"
    assert cache.key("textalloc", f, 5) != cache.key("textalloc-ignore", f, 5) != cache.key("adjusttext-ignore", f, 5)
