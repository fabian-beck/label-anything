"""The code under a picture of the documentation's Gallery: the problem it shows, as one would write it.

An excerpt is made from the problem itself, so it cannot differ from the picture. The items (and the layers of vector
obstacles) that have the same members become one expression over a list of data: what is the same for all of them
stands in the code, what differs is a field of the data. A comment above names each list, its length and one of its
records; the SVG and images behind the labels are variables. Attributes that only color the picture are left out.

``excerpt`` returns the code with the values of its variables, with which it makes that problem again
(``bench/tests/test_excerpt.py`` runs it).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

WIDTH = 69  # characters of a line: what a card of half the width shows
DATA = {"id", "x", "y", "text", "polygon", "points", "polylines", "circles", "rects", "polygons"}
"""Members that are data, even where all records (or the only one) have the same."""
NAMES = {"point": "points", "area": "areas", "line": "lines"}
ORDER = ("id", "class", "selector", "type", "text", "x", "y", "shape", "r", "width", "height", "anchor", "label", "mark")
"""Members that come first where they occur; the files have them by the alphabet."""
LANGUAGES = {"python": "Python", "javascript": "JavaScript"}


@dataclass(frozen=True)
class Var:
    """A variable or a field of the record ``d``."""
    name: str
    field: bool = False


@dataclass(frozen=True)
class Each:
    """``body`` for every record ``d`` of the list ``name``."""
    name: str
    body: Any


@dataclass(frozen=True)
class Joined:
    """The lists ``parts``, one after the other."""
    parts: tuple


def _ordered(v) -> Any:
    if isinstance(v, dict):
        first = [k for k in ORDER if k in v]
        return {k: _ordered(v[k]) for k in [*first, *(k for k in v if k not in first)]}
    return [_ordered(x) for x in v] if isinstance(v, list) and v and isinstance(v[0], dict) else v


def _shape(v) -> Any:
    return tuple((k, _shape(x)) for k, x in sorted(v.items())) if isinstance(v, dict) else None


def _groups(rows: list[dict]) -> list[list[dict]]:
    out: dict[Any, list[dict]] = {}
    for r in rows:
        kind = r.get("class") or (r.get("anchor") or {}).get("type")
        out.setdefault((kind, _shape(r)), []).append(r)
    return list(out.values())


def _template(rows: list[dict]) -> tuple[Any, list[dict]]:
    """The expression that makes each of ``rows`` from a record, and the records."""
    records: list[dict] = [{} for _ in rows]

    def go(vals: list, path: tuple[str, ...]):
        if isinstance(vals[0], dict):
            return {k: go([v[k] for v in vals], (*path, k)) for k in vals[0]}
        if path[-1] not in DATA and all(v == vals[0] for v in vals):
            return vals[0]
        name = path[-1]
        if name in records[0]:  # another member of that name: with the name of what it belongs to
            name = "_".join(path[-2:])
        for r, v in zip(records, vals):
            r[name] = v
        return Var(name, field=True)

    return go(rows, ()), records


def _abridged(problem: dict) -> dict:
    """The problem without what only the drawing uses."""
    used = {t.get("attr") for t in (problem.get("priority") or {}).get("terms", [])}
    items = []
    for it in problem["items"]:
        attrs = {k: v for k, v in (it.get("attrs") or {}).items() if k in used}
        items.append({**{k: v for k, v in it.items() if k != "attrs"}, **({"attrs": attrs} if attrs else {})})
    return {**{k: v for k, v in problem.items() if k not in ("version", "warm_start")}, "items": items}


def template(problem: dict, names: tuple[str, ...] = ()) -> tuple[dict, dict[str, Any]]:
    """The problem as an expression, and the values of its variables. ``names``: of the lists of items, in the order in
    which the problem has them (by default by the kind of their anchors)."""
    p = _ordered(_abridged(problem))
    data: dict[str, Any] = {}

    def lists(rows: list[dict], name) -> Any:
        parts = []
        for k, group in enumerate(_groups(rows)):
            body, records = _template(group)
            n = name(k, group[0])
            assert n not in data, f"two lists named {n!r}: name them"
            if "class" in body and len(group) == 1 and len(records[0]) == 1:  # one layer: its shapes are the data
                (field, shapes), = records[0].items()
                data[n] = shapes
                parts.append([{k: Var(n) if k == field else v for k, v in body.items()}])
                continue
            data[n] = records
            parts.append(Each(n, body))
        if all(isinstance(x, list) for x in parts):
            return [x for part in parts for x in part]
        return parts[0] if len(parts) == 1 else Joined(tuple(parts))

    out = {k: p[k] for k in ("canvas", "preset") if k in p}
    out["items"] = lists(p["items"], lambda k, it: names[k] if k < len(names) else NAMES[it["anchor"]["type"]])
    obstacles = dict(p.get("obstacles") or {})
    for kind, what in (("svg", "background"), ("raster", "image")):
        if kind in obstacles:
            data[what] = obstacles[kind]["source"]
            obstacles[kind] = {**obstacles[kind], "source": Var(what)}
    if "vector" in obstacles:
        obstacles["vector"] = lists(obstacles["vector"], lambda _k, v: {"lines": "edges"}.get(v["class"], v["class"]))
    if obstacles:
        out["obstacles"] = obstacles
    out.update({k: v for k, v in p.items() if k not in out})
    return out, data


# --- writing ----------------------------------------------------------------------------------------------------------
def _write(v, js: bool, indent: int = 0, room: int = 0) -> str:
    """The expression ``v``; ``room``: characters of its first line that are taken besides the indent."""
    if isinstance(v, Var):
        return (f"d.{v.name}" if js else f'd["{v.name}"]') if v.field else v.name
    if isinstance(v, bool) or v is None:
        return json.dumps(v) if js else repr(v)
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, (str, int, float)):
        return json.dumps(v, ensure_ascii=False)
    step = 2 if js else 4
    pad, end = " " * (indent + step), " " * indent
    if isinstance(v, Each):
        if js:
            return f"{v.name}.map((d) => ({_write(v.body, js, indent, room + len(v.name) + 14)}))"
        body = _write(v.body, js, indent + step, 0)
        return f"[\n{pad}{body}\n{pad}for d in {v.name}\n{end}]"
    if isinstance(v, Joined):
        if js:
            return "[\n" + "".join(f"{pad}...{_write(x, js, indent + step, 3)},\n" for x in v.parts) + end + "]"
        return " + ".join(_write(x, js, indent) for x in v.parts)
    if isinstance(v, dict):
        key = (lambda k: k if re.fullmatch(r"[A-Za-z_]\w*", k) else json.dumps(k)) if js else json.dumps
        parts = [(f"{key(k)}: ", x) for k, x in v.items()]
        o, c = ("{ ", " }") if js else ("{", "}")
        brackets = "{}"
    else:
        parts, (o, c), brackets = [("", x) for x in v], "[]", "[]"
    flat = [k + _write(x, js) for k, x in parts]
    line = o + ", ".join(flat) + c if flat else brackets
    if "\n" not in line and indent + room + len(line) < WIDTH:
        return line
    rows = [f"{pad}{k}{_write(x, js, indent + step, len(k))},\n" for k, x in parts]
    return f"{brackets[0]}\n{''.join(rows)}{end}{brackets[1]}"


def _record(r: dict, js: bool, width: int) -> list[str]:
    """A record for a comment, long lists cut short, in lines of ``width`` characters broken between its fields."""
    def cut(v):
        if isinstance(v, list):
            return f"[{cut(v[0])}, …]" if v and isinstance(v[0], list) and len(v) > 1 else _write(v, js)
        return _write(v, js)
    o, c = ("{ ", " }") if js else ("{", "}")
    fields = [(k if js else json.dumps(k)) + ": " + cut(v) for k, v in r.items()]
    parts = [f + ("," if k < len(fields) - 1 else c) for k, f in enumerate(fields)]
    lines = [o + parts[0]]
    for part in parts[1:]:
        if len(lines[-1]) + 1 + len(part) <= width:
            lines[-1] += " " + part
        else:
            lines.append(" " * len(o) + part)
    return lines


def _comments(data: dict[str, Any], js: bool) -> list[str]:
    mark, out = "//" if js else "#", []
    for name, v in data.items():
        if isinstance(v, str):
            out.append(f"{mark} {name}: what is drawn behind the labels, as " + ("SVG" if name == "background" else
                                                                                 "a data URL"))
        elif isinstance(v[0], dict):
            out.append(f"{mark} {name}: " + (f"{len(v)} records, the first" if len(v) > 1 else "one record"))
            out += [f"{mark}   {line}" for line in _record(v[0], js, WIDTH - len(mark) - 3)]
        else:
            out += [f"{mark} {name}: {len(v)} shapes, the first", f"{mark}   {_write(v[0], js)}"]
    return out


def excerpt(problem: dict, language: str, names: tuple[str, ...] = ()) -> tuple[str, dict[str, Any]]:
    """The code that solves ``problem``, in a language of ``LANGUAGES``, and the values of its variables."""
    js = language == "javascript"
    expr, data = template(problem, names)
    if js:
        head, call = 'import { place } from "@label-anything/core";', f"const result = place({_write(expr, js, 0, 21)});"
    else:
        head, call = "import label_anything as la", f"result = la.place_problem({_write(expr, js, 0, 26)})"
    return "\n".join([head, "", *_comments(data, js), call]) + "\n", data


def motion_excerpt(problem: dict, names: tuple[str, ...] = ()) -> str:
    """The code of an animation (JavaScript, whose helpers move the labels): ``problem`` solved again and again with the
    result before as the warm start."""
    expr, data = template(problem, names)
    first = next(iter(data))
    size = ((problem.get("defaults") or {}).get("font") or {}).get("size", 12)
    solve = _write({**expr, "warm_start": Var("result")}, True, 2, 17)
    return "\n".join([
        'import { place } from "@label-anything/core";',
        'import { LabelMotion, renderLabels } from "@label-anything/extras";', "",
        *_comments(data, True), "const motion = new LabelMotion();", "let result;", "",
        "function solve() {  // about ten times per second, while things move", f"  result = place({solve});",
        "  motion.target(result);", "}", "",
        "function draw(svgGroup) {  // on every animation frame",
        f"  const points = new Map({first}.map((d) => [d.id, [d.x, d.y]]));",
        "  const frame = motion.frame(points);",
        "  renderLabels(svgGroup, frame.result, {",
        f'    font: {{ family: "Noto Sans, sans-serif", size: {_write(size, True)}, weight: 400 }},',
        "    opacity: frame.opacity,", "    leaderOpacity: frame.leaderOpacity,", "  });", "}"]) + "\n"
