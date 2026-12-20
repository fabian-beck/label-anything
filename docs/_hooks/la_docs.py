"""MkDocs hooks of the documentation site (registered in mkdocs.yml).

* Architecture decisions are ``docs/adr/<area>/<name>.md`` (ADR project/decision-records), read on
  GitHub, not on the site. ``docs/adr/README.md`` lists them by area with their summaries, between
  ``<!-- la:adr-index -->`` and ``<!-- /la:adr-index -->``; ``python3 docs/_hooks/la_docs.py --adr-index``
  writes that list. The site's old addresses of the records redirect to GitHub.
* "ADR <area>/<name>" in a page's text links to that record on GitHub. A record without its
  title, summary and sections, a citation anywhere in the repository that names no record,
  and an index that is not current are warnings, which fail ``mkdocs build --strict``.
* A sentence of more than ``MAX_WORDS`` words in a page's prose is a warning too
  (``python3 docs/_hooks/la_docs.py [PAGE.md …]`` lists them).
* Links written as ``gh:path/in/the/repo`` point to that file on GitHub, at the tag being
  built (``LA_DOCS_TAG``, set by the Pages workflow, or ``GITHUB_REF_NAME`` on a ``v*``
  tag) or at ``main``.
* The JSON Schemas and presets of ``spec/`` are published with the site, under
  ``schema/`` and ``presets/``.
* ``<!-- la:bench SLOT -->`` on a page becomes that part of a run of the benchmark, the
  comparison with other labeling tools: the fragment ``bench/compare/page.py`` wrote into
  ``compare/page.json`` of the run directory (``bench-report/``, or ``LA_BENCH_REPORT``),
  with the run's images published under ``assets/benchmark/``. ``<!-- la:suite SLOT -->``
  does the same for a run of the regression suite (``bench/page.py``, ``page.json`` of the
  same directory, ``assets/suite/``), shown on the Gallery page. Without a run the two pages say so; with
  ``LA_BENCH_REPORT``, a run that cannot be shown is a warning.
"""

from __future__ import annotations

import json
import os
import posixpath
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from mkdocs.plugins import get_plugin_logger
from mkdocs.structure.files import File, Files

ROOT = Path(__file__).resolve().parents[2]
ADR_DIR = ROOT / "docs" / "adr"
ADR_INDEX = ADR_DIR / "README.md"
ADR_INDEX_SLOT = re.compile(r"(<!-- la:adr-index -->\n).*?(<!-- /la:adr-index -->)", re.S)
REPO = "https://github.com/fabian-beck/label-anything"
# The areas of ADR project/decision-records, in the order of the index.
AREAS = ("architecture", "text", "obstacles", "placement", "priority", "solver", "motion", "project")
SECTIONS = ("## Context", "## Decision", "## Consequences")
CITATION = re.compile(r"\bADR\s+([a-z]+/[a-z0-9-]+)")
# Code blocks, code spans and links, in which a citation stays as it is.
PROTECTED = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1[^\n]*$|`[^`]+`|\[[^\]]*\]\([^)]*\)", re.M | re.S)
# Files of the repository searched for citations.
SOURCES = {".md", ".rs", ".ts", ".mjs", ".js", ".py", ".json", ".toml", ".yml", ".html"}

# The runs a site shows (page.json, written by bench/compare/page.py and bench/page.py).
BENCH_FORMAT = 1
BENCH_FILE, BENCH_LINK = "la-bench:", "la-bench-page:"
BENCH_SLOT = re.compile(r"<!-- la:(bench|suite) ([a-z]+) -->")


@dataclass(frozen=True)
class Report:
    """One run: the page that shows it, its directory below the run directory, where its files go."""

    what: str
    page: str
    sub: str
    assets: str
    rebuild: str
    slots: tuple[str, ...]  # filled with a note in a build without the run
    readme: str  # how to run it


REPORTS = {
    "bench": Report("run of the comparison", "comparison.md", "compare", "assets/benchmark",
                    "python -m bench.compare page", ("summary", "problems", "measures"), "bench/compare/README.md"),
    "suite": Report("run of the regression suite", "gallery.md", "", "assets/suite",
                    "python -m bench.report", ("gallery",), "bench/README.md"),
}


def _none(r: Report, slot: str) -> str:
    """What a slot of the run's own page shows in a build without the run."""
    if slot == "run":
        address = "https://fabian-beck.github.io/label-anything/" + r.page.removesuffix(".md") + "/"
        return (f'<div class="admonition info"><p class="admonition-title">No {r.what} in this build</p>'
                f'<p>The tables and pictures of this page come from a {r.what}. The <a href="{address}">published '
                f'site</a> shows the latest one. To see your own, run it as <a href="{REPO}/blob/main/{r.readme}">'
                f"{r.readme}</a> describes and build the site again.</p></div>")
    return "<p><em>Shown when the site is built with a run.</em></p>" if slot in r.slots else ""


log = get_plugin_logger(__name__)


@dataclass
class Adr:
    id: str  # "<area>/<name>"
    title: str
    summary: str

    @property
    def area(self) -> str:
        return self.id.partition("/")[0]


_adrs: list[Adr] = []
_bench: dict[str, dict] = {}  # per report: page.json of its run and "dir", its directory; none without a run
_urls: dict[str, str] = {}  # the site's pages: source path -> address within the site


def _ref() -> str:
    tag = os.environ.get("LA_DOCS_TAG", "")
    if tag.startswith("v"):
        return tag
    ref = os.environ.get("GITHUB_REF_NAME", "")
    return ref if os.environ.get("GITHUB_REF_TYPE") == "tag" and ref.startswith("v") else "main"


def _load_adrs() -> None:
    """Read every record, by area and title, and warn about those out of form."""
    _adrs.clear()
    for p in sorted(ADR_DIR.rglob("*.md")):
        if p == ADR_INDEX:
            continue
        adr_id = p.relative_to(ADR_DIR).with_suffix("").as_posix()
        if adr_id.partition("/")[0] not in AREAS or adr_id.count("/") != 1:
            log.warning(f"docs/adr/{adr_id}.md: records are docs/adr/<area>/<name>.md, areas {', '.join(AREAS)}")
            continue
        text = p.read_text(encoding="utf-8")
        head = re.match(r"# (.+)\n\n((?:[^#\n].*\n)+)\n", text)
        found = [text.find(f"\n{s}\n") for s in SECTIONS]
        if not head or -1 in found or found != sorted(found):
            log.warning(f"docs/adr/{adr_id}.md: needs a '# title', a summary and the sections {', '.join(SECTIONS)}")
            continue
        _adrs.append(Adr(adr_id, head.group(1), " ".join(head.group(2).split())))
    _adrs.sort(key=lambda a: (AREAS.index(a.area), a.title))


def _check_citations() -> None:
    """Warn about every "ADR <area>/<name>" in the repository that names no record."""
    try:
        listed = subprocess.run(
            ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout.splitlines()
    except (OSError, subprocess.CalledProcessError):
        return  # not a git checkout
    known = {a.id for a in _adrs}
    for name in listed:
        p = ROOT / name
        if p.suffix not in SOURCES or not p.is_file() or p.stat().st_size > 1_000_000:
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        for m in CITATION.finditer(text):
            if m.group(1) not in known:
                line = text.count("\n", 0, m.start()) + 1
                log.warning(f"{name}:{line}: ADR {m.group(1)} does not exist")


def _load_bench() -> None:
    """Read ``page.json`` of the runs, where there are ones this site can show."""
    _bench.clear()
    named = os.environ.get("LA_BENCH_REPORT", "")
    root = Path(named) if named else ROOT / "bench-report"
    note = log.warning if named else log.info  # a run asked for must be shown
    for key, r in REPORTS.items():
        run = root / r.sub if r.sub else root
        path = run / "page.json"
        if not path.is_file():
            note(f"no {r.what} to show: {path} does not exist")
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            note(f"{path}: cannot be read ({e})")
            continue
        if not isinstance(data, dict) or data.get("format") != BENCH_FORMAT or not isinstance(data.get("slots"), dict):
            note(f"{path}: written for another version of the site (format {data.get('format')!r}, "
                 f"this site reads {BENCH_FORMAT}); build the run's page again with {r.rebuild}")
            continue
        _bench[key] = {**data, "dir": run}
        log.info(f"{r.what} of {data.get('generated_at')} ({path}), {len(data.get('files') or [])} files")


def on_config(config):
    _load_adrs()
    _check_citations()
    _check_adr_index()
    _load_bench()
    # the records were pages of the site: their addresses lead to GitHub
    for plugin in config.plugins.values():
        maps = getattr(plugin, "config", {}).get("redirect_maps") if hasattr(plugin, "config") else None
        if isinstance(maps, dict):
            for a in _adrs:
                maps.setdefault(f"adr/{a.id}.md", _adr_url(a.id, "main"))
    return config


def on_files(files: Files, config) -> Files:
    _urls.clear()
    _urls.update({f.src_uri: f.url for f in files if f.is_documentation_page()})
    published = [(f"schema/{p.name}", p) for p in sorted((ROOT / "spec" / "schema").glob("*.json"))]
    published += [(f"presets/{p.name}", p) for p in sorted((ROOT / "spec" / "presets").glob("*.json"))]
    for uri, src in published:
        files.append(File.generated(config, uri, abs_src_path=str(src)))
    for key, run in _bench.items():
        assets = REPORTS[key].assets
        for kind in ("css", "js"):
            files.append(File.generated(config, f"{assets}/page.{kind}", content=run.get(kind) or ""))
        root = run["dir"].resolve()
        for rel in run.get("files") or []:
            src = (root / rel).resolve()
            if src.is_file() and src.is_relative_to(root):  # the run's own files only
                files.append(File.generated(config, f"{assets}/{rel}", abs_src_path=str(src)))
    return files


def _adr_index() -> str:
    """The list of the records in ``docs/adr/README.md``, by area."""
    out = []
    for area in AREAS:
        rows = [a for a in _adrs if a.area == area]
        if rows:
            out += [f"## {area.capitalize()}", ""]
            out += [f"* [{a.title}]({a.id}.md) — {a.summary}" for a in rows]
            out.append("")
    return "\n".join(out)


def _check_adr_index() -> None:
    text = ADR_INDEX.read_text(encoding="utf-8") if ADR_INDEX.is_file() else ""
    m = ADR_INDEX_SLOT.search(text)
    if not m or text[m.end(1):m.start(2)] != _adr_index():
        log.warning("docs/adr/README.md: the index of the records is not current; "
                    "write it with python3 docs/_hooks/la_docs.py --adr-index")


def _adr_url(adr_id: str, ref: str) -> str:
    return f"{REPO}/blob/{ref}/docs/adr/{adr_id}.md"


def _link_adrs(markdown: str, src_uri: str) -> str:
    known = {a.id for a in _adrs}
    ref = _ref()

    def link(m: re.Match) -> str:
        if m.group(1) not in known:
            return m.group(0)
        return f"[{m.group(0)}]({_adr_url(m.group(1), ref)})"

    out, pos = [], 0
    for m in PROTECTED.finditer(markdown):
        out += [CITATION.sub(link, markdown[pos : m.start()]), m.group(0)]
        pos = m.end()
    out.append(CITATION.sub(link, markdown[pos:]))
    return "".join(out)


GH_LINK = re.compile(r"\]\(gh:([^)\s]*)\)")

# Prose: the most words a sentence of a page may have (docs/README.md: short sentences, one statement each).
MAX_WORDS = 30
FENCE = re.compile(r"^\s*(```|~~~)")
NOT_PROSE = re.compile(r"^\s*(#|\||!!!|\?\?\?|===|--8<--|<!--|-->|---\s*$|\[\^?[^\]]*\]:)")
LIST_ITEM = re.compile(r"^\s*([*+-]|\d+\.)\s+")
INLINE = [
    (re.compile(r"<!--.*?-->", re.S), " "),
    (re.compile(r"`[^`]*`"), "X"),  # a code span is one word
    (re.compile(r"!\[[^\]]*\]\([^)]*\)"), " "),
    (re.compile(r"\[([^\]]*)\]\([^)]*\)"), r"\1"),
    (re.compile(r"\[([^\]]*)\]\[[^\]]*\]"), r"\1"),
    (re.compile(r"<[^>]+>"), " "),
    (re.compile(r"\{[^}]*\}"), " "),  # attribute lists
    (re.compile(r":[a-z0-9-]+:"), " "),  # icons
]
SENTENCE_END = re.compile(r"(?<=[.!?])[*_)\"”’]*\s+")


def long_sentences(markdown: str, limit: int = MAX_WORDS) -> list[tuple[int, int, str]]:
    """``(line, words, sentence)`` of every sentence of the page's prose with more than ``limit`` words.

    Prose is the text outside front matter, code blocks, tables, headings, admonition and tab titles, snippets
    and HTML tags; a list item is a paragraph of its own, a code span one word and a link its text."""
    lines = markdown.split("\n")
    start = 0
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), 0)
        start = end + 1
    blocks: list[tuple[int, list[str]]] = []
    fence = None
    for no in range(start, len(lines)):
        line = lines[no]
        m = FENCE.match(line)
        if fence:
            if m and m.group(1) == fence:
                fence = None
            continue
        if m:
            fence = m.group(1)
            blocks.append((no + 1, []))
            continue
        if not line.strip() or NOT_PROSE.match(line):
            blocks.append((no + 1, []))
            continue
        item = LIST_ITEM.match(line)
        if item or not blocks or not blocks[-1][1]:
            blocks.append((no + 1, [line[item.end():] if item else line]))
        else:
            blocks[-1][1].append(line)
    out = []
    for no, parts in blocks:
        text = " ".join(p.strip() for p in parts)
        for pattern, repl in INLINE:
            text = pattern.sub(repl, text)
        for sentence in SENTENCE_END.split(text.replace("**", "").replace("*", "")):
            words = [w for w in sentence.split() if re.search(r"[A-Za-z0-9]", w)]
            if len(words) > limit:
                out.append((no, len(words), " ".join(sentence.split())))
    return out


def on_page_markdown(markdown: str, page, config, files) -> str:
    for no, n, sentence in long_sentences(markdown):
        log.warning(f"docs/{page.file.src_uri}:{no}: a sentence of {n} words (at most {MAX_WORDS}): "
                    f"{sentence[:80]}…")
    markdown = _link_adrs(markdown, page.file.src_uri)
    ref = _ref()
    return GH_LINK.sub(lambda m: f"]({_gh_url(m.group(1), ref)})", markdown)


def _gh_url(path: str, ref: str) -> str:
    """A file links as ``blob/<ref>/…``, a directory as ``tree/<ref>/…``."""
    kind = "tree" if (ROOT / path.split("#", 1)[0]).is_dir() else "blob"
    return f"{REPO}/{kind}/{ref}/{path}"


TAG = re.compile(r"(<[^>]*>)")


def _to(src_uri: str, here: str) -> str | None:
    """The address of the page ``src_uri`` as seen from the directory ``here`` of the site."""
    url = _urls.get(src_uri)
    if url is None:
        return None
    rel = posixpath.relpath(url.rstrip("/") or ".", here)
    return rel + "/" if url.endswith("/") or not url else rel


def _link_adrs_html(html: str) -> str:
    """"ADR <area>/<name>" in the text of ``html`` (not in tags, links or code) as links to the records."""
    known = {a.id for a in _adrs}
    ref = _ref()

    def link(m: re.Match) -> str:
        return f'<a href="{_adr_url(m.group(1), ref)}">{m.group(0)}</a>' if m.group(1) in known else m.group(0)

    out, skip = [], 0
    for part in TAG.split(html):
        if part.startswith("<"):
            name = re.match(r"</?([a-zA-Z0-9]+)", part)
            if name and name.group(1).lower() in ("a", "code", "pre", "script", "style", "svg"):
                skip += -1 if part.startswith("</") else 0 if part.endswith("/>") else 1
        elif skip <= 0:
            part = CITATION.sub(link, part)
        out.append(part)
    return "".join(out)


def on_post_page(output: str, page, config) -> str:
    """Fill the slots of the runs (after the search index is built: their tables are not indexed)."""
    if "<!-- la:bench " not in output and "<!-- la:suite " not in output:
        return output
    here = posixpath.dirname(page.file.dest_uri) or "."
    started: set[str] = set()

    def fill(m: re.Match) -> str:
        key, slot = m.group(1), m.group(2)
        r, run = REPORTS[key], _bench.get(key)
        if run is None:
            return _none(r, slot) if page.file.src_uri == r.page else ""
        if slot not in run["slots"]:
            log.warning(f"{page.file.src_uri}: the {r.what} has no slot {slot!r}")
            return ""
        html = run["slots"][slot]
        if not html:
            return ""
        assets = posixpath.relpath(r.assets, here)
        link = "" if page.file.src_uri == r.page else _to(r.page, here) or ""
        html = _link_adrs_html(html).replace(BENCH_FILE, assets + "/").replace(BENCH_LINK, link)
        if key not in started:  # once per page: the style sheet before the first fragment, the script when parsed
            started.add(key)
            html = (f'<link rel="stylesheet" href="{assets}/page.css">{html}'
                    f'<script src="{assets}/page.js" defer></script>')
        return html

    return BENCH_SLOT.sub(fill, output)



if __name__ == "__main__":
    # python3 docs/_hooks/la_docs.py [PAGE.md …]: the sentences over MAX_WORDS words, as the site's build warns of
    # them (every page of the site without arguments).
    # python3 docs/_hooks/la_docs.py --adr-index: write the index of the records in docs/adr/README.md.
    import sys

    if sys.argv[1:] == ["--adr-index"]:
        _load_adrs()
        text = ADR_INDEX.read_text(encoding="utf-8")
        new = ADR_INDEX_SLOT.sub(lambda m: m.group(1) + _adr_index() + m.group(2), text)
        if new == text and not ADR_INDEX_SLOT.search(text):
            sys.exit(f"{ADR_INDEX}: no <!-- la:adr-index --> … <!-- /la:adr-index --> to fill")
        ADR_INDEX.write_text(new, encoding="utf-8")
        sys.exit(0)

    pages = [Path(p) for p in sys.argv[1:]] or [
        p for p in sorted((ROOT / "docs").rglob("*.md"))
        if p.relative_to(ROOT / "docs").parts[0] not in ("adr", "project") and not p.name.startswith(("_", "README"))]
    found = 0
    for p in pages:
        for no, n, sentence in long_sentences(p.read_text(encoding="utf-8")):
            found += 1
            print(f"{p}:{no}: {n} words: {sentence}")
    print(f"{found} sentences over {MAX_WORDS} words", file=sys.stderr)
    sys.exit(1 if found else 0)
