"""The ablation runner: patches, variants, the comparison with the reference and the report."""
from __future__ import annotations

import copy

import jsonschema
import pytest

from bench import ablation
from bench.common import paths
from bench.common.jsonio import read_json, write_json
from bench.common.spec import effective_options, schema

SAMPLES = paths.REPO / "conformance" / "problems"


def _patched(name: str, problem: dict) -> dict | None:
    v = ablation.BY_NAME[name]
    return problem if v.patch is None else v.patch(problem, effective_options(problem))


def test_variants_are_named_once_and_grouped():
    names = [v.name for v in ablation.VARIANTS]
    assert len(names) == len(set(names)) and names[0] == "reference"
    groups = [v.group for v in ablation.VARIANTS]
    assert all(g in ablation.GROUPS for g in groups)
    assert groups == sorted(groups, key=ablation.GROUPS.index)  # the report prints one table per group


def test_patches_leave_the_problem_alone():
    p = read_json(SAMPLES / "scatter-basic.json")
    before = copy.deepcopy(p)
    for v in ablation.VARIANTS:
        _patched(v.name, p)
    assert p == before


@pytest.mark.parametrize("sample", ["scatter-basic", "area-anchor", "regions-map", "elbow-boundary", "warm-start"])
def test_every_variant_gives_a_valid_problem(sample):
    """A variant that sets an option the format no longer has fails here."""
    p = read_json(SAMPLES / f"{sample}.json")
    validator = jsonschema.Draft202012Validator(schema("problem"))
    for v in ablation.VARIANTS:
        q = _patched(v.name, p)
        if q is None:
            continue
        errors = [e.message for e in validator.iter_errors(q)]
        assert not errors, f"{v.name} on {sample}: {errors[:2]}"


def test_ladder_patches_follow_the_effective_ladder():
    p = {"version": "1", "items": []}
    assert _patched("no-wrap", p)["degrade"] == ["alternatives", "distant", "evict_lower", "omit"]
    assert _patched("no-ladder", p)["degrade"] == ["omit"]
    # nothing to drop: the variant does not apply
    assert _patched("no-wrap", {**p, "degrade": ["distant", "omit"]}) is None
    low = {**p, "placement": {"aggressiveness": "low"}}
    assert _patched("no-distant-step", low) is None
    high = _patched("high-no-shrink", p)
    assert high["placement"]["aggressiveness"] == "high" and not any(s.startswith("shrink") for s in high["degrade"])


def test_model_patches():
    p = {"version": "1", "items": []}  # preset auto: adjacent and slider, distant when crowded
    q = _patched("no-distant", p)
    assert q["placement"]["models"] == ["adjacent", "slider"] and "distant" not in q["degrade"]
    assert _patched("distant-upfront", p)["placement"]["models"] == ["adjacent", "slider", "distant"]
    scatter = {**p, "preset": "scatter"}
    assert _patched("distant-upfront", scatter) is None  # it has them from the start
    assert _patched("no-distant", scatter)["placement"]["models"] == ["adjacent", "slider"]


def test_soft_classes_patch_sets_the_weights_only():
    p = {"version": "1", "items": [], "preset": "scatter", "avoid": {"label": {"grid": 0.5, "frame": "hard"}}}
    q = _patched("no-soft-classes", p)
    assert q["avoid"]["label"]["grid"] == 0 and q["avoid"]["label"]["frame"] == "hard"
    assert q["avoid"]["label"]["points"] == 0 and q["avoid"]["leader"]["lines"] == 0
    assert "labels" not in q["avoid"]["label"]  # hard by default: left alone


def test_absolute_paths(tmp_path):
    (tmp_path / "bg.svg").write_text("<svg/>")
    p = {"obstacles": {"svg": {"path": "bg.svg"}, "raster": [{"source": "data:image/png;base64,AAAA"},
                                                              {"source": "missing.png"}]}}
    q = ablation.absolute_paths(p, tmp_path)
    assert q["obstacles"]["svg"]["path"] == str((tmp_path / "bg.svg").resolve())
    assert q["obstacles"]["raster"] == p["obstacles"]["raster"]  # a data URL, and a name that is no file
    assert p["obstacles"]["svg"]["path"] == "bg.svg"


def _cell(variant, problem, usable, unclear=0.1, runtime=10.0, **extra):
    return {"variant": variant, "problem": problem, "group": "g", "applies": True, "digest": "d",
            "metrics": {"usable": usable, "usable_rate": usable / 10, "usable_weighted": usable / 10,
                        "hard_conflicts": 0, "hard_spacing": 0, "clarity_unclear_rate": unclear,
                        "points_covered_rate": 0.0, "labels_close_rate": 0.0, "leader_rate": 0.2,
                        "priority_inversions": 0, "clutter": 0.05},
            "runtime_ms": runtime, "cpu_ms": runtime, **extra}


def test_compare_and_report(tmp_path):
    cells = [_cell("reference", "a", 8), _cell("reference", "b", 6),
             _cell("no-fan", "a", 7, unclear=0.2, runtime=5.0), _cell("no-fan", "b", 6),
             {"variant": "no-wrap", "problem": "a", "group": "g", "applies": False}]
    for c in cells:
        write_json(tmp_path / "cells" / c["variant"] / f"{c['problem']}.json", c, nd=6)
    loaded = ablation.load_cells(tmp_path)
    c = ablation.compare(loaded["reference"], loaded["no-fan"])
    assert (c["problems"], c["changed"], c["usable"], c["better"], c["worse"]) == (2, 1, -1, 0, 1)
    assert c["usable_ref"] == 14 and c["unclear_pp"] == pytest.approx(5.0)
    assert c["runtime"] == pytest.approx(0.5 ** 0.5) and c["cpu_sum"] == pytest.approx(0.75)
    text = ablation.report(tmp_path)
    assert "| `no-fan` | 1/2 | -1 |" in text and "`no-wrap`" in text  # a variant that applied nowhere: 0/0
    assert (tmp_path / "summary.json").exists()
