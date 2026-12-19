"""The other tools' results, kept between runs of the comparison while what they depend on is unchanged.

    python -m bench.compare run --engine PATH --cache DIR [--fresh]   reuse what DIR holds, solve the rest
    python -m bench.compare plan --cache DIR [--fresh]                the tools that have something to solve

Label Anything is solved in every run (seconds, and its results are what a change of the repository changes). The
other tools take minutes, and their result on a problem changes only when the problem, the tool or the way it is
solved and timed changes. With ``--cache DIR`` a run keeps each tool's result on each problem in DIR
(``<tool>/<group>__<problem>.json``) and solves a tool on a problem again only when the key of the pair changed. The
key hashes everything the pair's result and time depend on:

* **the problem**: the file the tool is handed (the build writes the same bytes for the same problem; no image is
  handed to a tool);
* **the tool**: what pins it (``Baseline.pip``: the lines of the requirement files, the other tools' own packages
  left out; ``Baseline.npm``: the entries of ``bench/baselines/package-lock.json`` of the packages its script imports,
  their dependencies included; ``Baseline.install``: the scripts that install it), ``bench/requirements.txt`` (the
  environment every adapter runs in), its adapter (the files of ``bench/`` the adapter module imports, directly or
  not; the packages' ``__init__.py`` are left out: they document, register and re-export) and the script it runs
  (``Baseline.scripts``);
* **the protocol**: the number of timed solves and the code that solves and times (``protocol``).

The scores are not in the key: every run scores and draws every result again with the evaluator of its commit, and
makes the choice between a tool's two obstacle trials (``bench/compare/run.py``) again from the results of both, which
the entry keeps; a pair whose choice changes is solved again. An entry also keeps the tool's version and the run that
measured it (``measured``: when, at which commit, on which machine). ``--fresh`` solves every pair and writes its
entry anew (releases: every tool measured in the run of the release).
"""
from __future__ import annotations

import ast
import functools
import hashlib
import inspect
import json
from pathlib import Path

from ..baselines import BASELINES
from ..common import paths
from ..common.jsonio import read_json

FORMAT = 1
"""The format of an entry; part of every key."""
REQUIREMENTS = (paths.BENCH / "requirements.txt", paths.BENCH / "baselines" / "requirements.txt")
LOCK = paths.BENCH / "baselines" / "package-lock.json"


def _sha(*parts: str | bytes) -> str:
    h = hashlib.sha256()
    for p in parts:
        b = p if isinstance(p, bytes) else p.encode("utf-8")
        h.update(len(b).to_bytes(8, "little"))
        h.update(b)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# what a tool depends on
# ---------------------------------------------------------------------------
def _module_file(name: str) -> Path | None:
    p = paths.REPO.joinpath(*name.split("."))
    if p.with_suffix(".py").is_file():
        return p.with_suffix(".py")
    return None  # a package (its __init__.py is left out) or not a module of bench/


def code_files(module: str) -> list[Path]:
    """The files of ``bench/`` that ``module`` imports, directly or not (at the top or in a function), itself
    included and the packages' ``__init__.py`` left out."""
    seen: dict[str, Path] = {}
    todo = [module]
    while todo:
        name = todo.pop()
        f = _module_file(name)
        if name in seen or f is None:
            continue
        seen[name] = f
        pkg = name.rpartition(".")[0]
        for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"), str(f))):
            if isinstance(node, ast.Import):
                todo += [a.name for a in node.names if a.name.split(".")[0] == "bench"]
            elif isinstance(node, ast.ImportFrom):
                if node.level:
                    base = pkg.split(".")[: len(pkg.split(".")) - node.level + 1]
                    mod = ".".join(base + ([node.module] if node.module else []))
                else:
                    mod = node.module or ""
                if mod.split(".")[0] == "bench":
                    todo += [mod, *(f"{mod}.{a.name}" for a in node.names)]
    return sorted(seen.values())


def pip_pins(own: tuple[str, ...]) -> list[str]:
    """The requirement lines a Python tool runs with: every pin of the requirement files but the other tools'
    own packages."""
    others = {p.lower() for b in BASELINES.values() for p in b.pip} - {p.lower() for p in own}
    out = []
    for f in REQUIREMENTS:
        for line in f.read_text(encoding="utf-8").splitlines():
            line = line.split("#", 1)[0].strip()
            if line and line.split("==")[0].strip().lower() not in others:
                out.append(line)
    return out


def npm_pins(packages: tuple[str, ...]) -> list[str]:
    """The entries of the lock file a Node tool runs with: its packages and, by node_modules resolution, their
    dependencies (peer and optional ones included), each as ``path version integrity``."""
    pkgs = read_json(LOCK)["packages"]

    def resolve(parent: str, name: str) -> str | None:
        while True:
            cand = f"{parent}/node_modules/{name}" if parent else f"node_modules/{name}"
            if cand in pkgs:
                return cand
            if not parent:
                return None
            i = parent.rfind("/node_modules/")
            parent = parent[:i] if i >= 0 else ""

    seen: dict[str, str] = {}
    todo = [("", p) for p in packages]
    while todo:
        parent, name = todo.pop()
        path = resolve(parent, name)
        if path is None:
            if not parent:
                raise ValueError(f"{name} is not in {LOCK.name}")
            continue  # an optional or peer dependency that is not installed
        if path in seen:
            continue
        e = pkgs[path]
        seen[path] = f"{path} {e.get('version')} {e.get('integrity')}"
        for k in ("dependencies", "optionalDependencies", "peerDependencies"):
            todo += [(path, d) for d in e.get(k) or {}]
    return sorted(seen.values())


def protocol() -> list:
    """The code that solves and times a tool on a problem (its source is part of every key)."""
    from ..run import Solver, choose_soft, pick_soft, run_command
    from . import run

    return [run.solve_timed, run.soft_score, choose_soft, pick_soft, Solver.solve, Solver.warmup, run_command]


@functools.lru_cache(maxsize=None)
def tool_inputs(name: str) -> tuple[tuple[str, str], ...]:
    """What the results of tool ``name`` depend on besides the problem and the protocol: ``(what, digest)`` pairs."""
    b = BASELINES[name]
    here = paths.BENCH / "baselines"
    files = [*code_files(b.module), *(here / s for s in b.scripts), *(here / s for s in b.install),
             paths.BENCH / "requirements.txt"]
    out = [(str(f.relative_to(paths.REPO)), _sha(f.read_bytes())) for f in files]
    if b.pip:
        out.append(("pip", _sha(*pip_pins(b.pip))))
    if b.npm:
        out.append(("npm", _sha(*npm_pins(b.npm))))
    return tuple(out)


@functools.lru_cache(maxsize=None)
def protocol_digest() -> str:
    return _sha(*(inspect.getsource(f) for f in protocol()))


def key(name: str, problem_path: Path, runs: int) -> str:
    """The key of tool ``name`` on the problem in ``problem_path`` with ``runs`` timed solves."""
    return _sha(json.dumps({"format": FORMAT, "tool": name, "inputs": tool_inputs(name), "runs": runs,
                            "protocol": protocol_digest(), "problem": _sha(Path(problem_path).read_bytes())},
                           sort_keys=True))


# ---------------------------------------------------------------------------
# the entries
# ---------------------------------------------------------------------------
class Cache:
    """The entries in ``root`` for a run with ``runs`` timed solves; ``measured``: this run (when, commit,
    machine), written into the entries it solves."""

    def __init__(self, root: Path, runs: int, measured: dict, fresh: bool = False):
        self.root, self.runs, self.measured, self.fresh = Path(root), runs, measured, fresh
        self._seen: dict[Path, tuple[dict | None, str]] = {}  # lookups of this run (scoring the trials takes time)

    def path(self, name: str, p: dict) -> Path:
        return self.root / name / f"{p['group']}__{p['name']}.json"

    def key(self, name: str, p: dict) -> str:
        return key(name, p["problem"], self.runs)

    def lookup(self, name: str, p: dict, problem: dict, truth: dict | None) -> tuple[dict | None, str]:
        """The entry of tool ``name`` on problem ``p`` if it can be reused, else None; and why (for the log)."""
        f = self.path(name, p)
        if f not in self._seen:
            self._seen[f] = self._lookup(name, p, problem, truth)
        return self._seen[f]

    def _lookup(self, name: str, p: dict, problem: dict, truth: dict | None) -> tuple[dict | None, str]:
        if self.fresh:
            return None, "fresh run"
        f = self.path(name, p)
        if not f.is_file():
            return None, "not solved before"
        try:
            e = read_json(f)
        except (OSError, ValueError):
            return None, "unreadable entry"
        if e.get("format") != FORMAT or e.get("key") != self.key(name, p):
            return None, "changed"
        if e.get("trials"):
            from ..eval import evaluate
            from ..run import pick_soft
            from .run import soft_score

            mode, choice = pick_soft({m: evaluate(problem, r, truth, removal_test=False)
                                      for m, r in e["trials"].items()}, soft_score)
            if mode != e.get("soft"):
                return None, f"obstacle choice now {mode}"
            e["choice"] = choice
        return e, "reused"

    def store(self, name: str, p: dict, version: str | None, *, result: dict | None = None,
              time_ms: dict | None = None, soft: str | None = None, trials: dict | None = None,
              skipped: str | None = None) -> None:
        e = {"format": FORMAT, "key": self.key(name, p), "method": name, "group": p["group"], "problem": p["name"],
             "measured": self.measured, "version": version}
        if skipped is not None:
            e["skipped"] = skipped
        else:
            e.update(result=result, time_ms=time_ms, soft=soft, trials=trials or None)
        # unrounded (``repr`` of a float reads back as the same float): a reused result is scored exactly as the
        # run that solved it scored it
        f = self.path(name, p)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(e, sort_keys=True, default=lambda o: o.item()), encoding="utf-8")
        self._seen.pop(f, None)

    def prune(self, keep: set[Path]) -> list[Path]:
        """Remove the entries not in ``keep`` (tools or problems no longer in the comparison)."""
        gone = [f for f in sorted(self.root.glob("*/*.json")) if f not in keep]
        for f in gone:
            f.unlink()
        return gone
