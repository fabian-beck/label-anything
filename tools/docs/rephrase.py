#!/usr/bin/env python3
"""Improve the phrasing of pages of the documentation site with an OpenAI model.

    OPENAI_API_KEY=... python3 tools/docs/rephrase.py docs/tutorials/priority.md
    python3 tools/docs/rephrase.py --estimate docs/tutorials/*.md     # no key, no request

A page is rewritten in place, one after the other, for a review with `git diff`. The model
reads the whole page but rewrites only its paragraphs, list items and tables: headings,
code, included files, HTML and pictures stay. A new text is taken only

1. if it has the code, link targets, numbers and bold terms of the old one (`problems`), and
2. if a second request, which sees only the two texts, finds the same statements in both.

The writing rules come from docs/README.md and CLAUDE.md. Needs only Python's library.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import textwrap
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
URL = "https://api.openai.com/v1/responses"
WIDTH = 92

REWRITE = """You edit the documentation of Label Anything, a library that places labels in
charts, maps and diagrams. You get a page in Markdown and its text blocks by number.
Improve the phrasing of the blocks that need it: clearer, more natural, easier to follow
for a reader who is new to the library and may not be a native speaker of English.

* Keep every statement, condition and exception, and add none. Do not make a claim
  stronger or weaker. If you are not sure what a sentence means, leave its block alone.
* Return only blocks that you make clearly better. Most sentences may be good already; a
  synonym is not an improvement.
* Keep the plain, factual tone: no marketing, no filler, no address such as "simply".
* Keep code spans, link targets, numbers, bold terms and Markdown syntax exactly. In a
  table keep the rows, the columns and the first column.
* Keep the technical terms of the page, and one name for one thing.
* Use American English and no em dashes. Do not make a block longer without need.

The project's own rules for its pages:

"""

COMPARE = """You compare two versions of text blocks from technical documentation. Report a
block only if a reader would learn something different from the new version: a statement,
condition, exception or default that is lost, added, stronger, weaker or now ambiguous, or
a technical term that changed. Differences of style alone are fine."""


def rules():
    """The writing rules, from the files that hold them."""
    readme = (ROOT / "docs/README.md").read_text(encoding="utf8")
    claude = (ROOT / "CLAUDE.md").read_text(encoding="utf8")
    pages = re.search(r"^## How pages are written\n(.*?)^## ", readme, re.M | re.S)
    text = re.search(r"^\* \*\*Text that users read\*\*.*?(?=^\* )", claude, re.M | re.S)
    return pages[1].strip() + "\n" + text[0].strip()


# --- The text blocks of a page ------------------------------------------------------------

ITEM = re.compile(r"(\s*)([*+-]|\d+[.)]|:)(\s+)")
FENCE = re.compile(r"\s*(`{3,}|~{3,})")
# Lines that are no text: headings, HTML, tabs and admonitions, includes, pictures, rules,
# abbreviations and link definitions, attributes.
OTHER = re.compile(r"\s*(#|<|===|!!!|\?\?\?|--8<--|!\[|\[!\[|---|\*?\[[^\]]+\]:|\{:?\s*[.#])")


class Block:
    """A paragraph, a list item or a table: lines[start:end] of the page."""

    def __init__(self, lines, start, end):
        self.start, self.end = start, end
        first = lines[start]
        self.table = first.lstrip().startswith("|")
        item = None if self.table else ITEM.match(first)
        self.first = item[0] if item else first[: len(first) - len(first.lstrip())]
        self.rest = " " * len(self.first)
        texts = [first[len(self.first):]] + [line.strip() for line in lines[start + 1:end]]
        self.text = ("\n" if self.table else " ").join(texts)

    def lines(self, text):
        """The lines of the page for a new text."""
        if self.table:
            return [self.first + line.strip() for line in text.strip().split("\n")]
        return textwrap.wrap(" ".join(text.split()), WIDTH, initial_indent=self.first,
                             subsequent_indent=self.rest, break_long_words=False,
                             break_on_hyphens=False)


def blocks(lines):
    """The text blocks of a page."""
    out, i = [], 0
    if lines and lines[0] == "---":  # front matter
        i = lines.index("---", 1) + 1
    while i < len(lines):
        line = lines[i]
        fence = FENCE.match(line)
        if fence:
            i += 1
            while i < len(lines) and lines[i].strip() != fence[1]:
                i += 1
            i += 1
        elif not line.strip():
            i += 1
        elif OTHER.match(line):
            html = line.lstrip().startswith("<")
            i += 1
            while html and i < len(lines) and lines[i].strip():
                i += 1
        else:
            start, table = i, line.lstrip().startswith("|")
            i += 1
            while i < len(lines) and lines[i].strip() and not FENCE.match(lines[i]) and (
                table or not (ITEM.match(lines[i]) or OTHER.match(lines[i]))
            ):
                i += 1
            block = Block(lines, start, i)
            if re.search(r"[a-z]{2,} [a-z]{2,}", block.text):  # prose, not a lone name
                out.append(block)
    return out


# --- What a new text must keep ------------------------------------------------------------

KEPT = {
    "code": re.compile(r"`[^`]+`"),
    "link targets": re.compile(r"\]\([^)]*\)"),
    "bold terms": re.compile(r"\*\*[^*]+\*\*"),
    "HTML, icons and attributes": re.compile(r"<[^>]+>|:[a-z]+-[a-z0-9-]+:|\{[^}]*\}"),
}


def problems(block, new):
    """Why the new text cannot replace the block's: a list, empty if it can."""
    out, old_rest, new_rest = [], " ".join(block.text.split()), " ".join(new.split())
    for name, pattern in KEPT.items():
        if set(pattern.findall(old_rest)) != set(pattern.findall(new_rest)):
            out.append(name)
        if name != "bold terms":
            old_rest, new_rest = pattern.sub(" ", old_rest), pattern.sub(" ", new_rest)
    number = re.compile(r"\d+(?:[.,]\d+)*")
    if sorted(number.findall(old_rest)) != sorted(number.findall(new_rest)):
        out.append("numbers")
    if "—" in new and "—" not in block.text:
        out.append("em dash")
    if block.table:
        def cells(text):
            return [re.split(r"(?<!\\)\|", row.strip()) for row in text.strip().split("\n")]
        a, b = cells(block.text), cells(new)
        if [len(r) for r in a] != [len(r) for r in b] or any(
            x[1].strip() != y[1].strip() for x, y in zip(a, b)
        ):
            out.append("table layout")
    elif any(ITEM.match(line) or OTHER.match(line) for line in block.lines(new)[1:]):
        out.append("a line that starts like Markdown syntax")
    return out


# --- The model ----------------------------------------------------------------------------

def schema(name, field):
    """Answers are {"blocks": [{"id": ..., field: ...}]}."""
    entry = {"type": "object", "additionalProperties": False, "required": ["id", field],
             "properties": {"id": {"type": "integer"}, field: {"type": "string"}}}
    return {"type": "json_schema", "name": name, "strict": True, "schema": {
        "type": "object", "additionalProperties": False, "required": ["blocks"],
        "properties": {"blocks": {"type": "array", "items": entry}}}}


class Model:
    def __init__(self, args):
        self.args, self.input, self.output = args, 0, 0

    def ask(self, instructions, content, name, field):
        """The model's answer as {id: field}."""
        body = {"model": self.args.model, "instructions": instructions, "input": content,
                "reasoning": {"effort": self.args.effort}, "store": False,
                "text": {"format": schema(name, field)}}
        request = urllib.request.Request(URL, json.dumps(body).encode(), {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=900) as response:
                    answer = json.load(response)
                break
            except urllib.error.HTTPError as error:
                message = error.read().decode(errors="replace")
                if (error.code != 429 and error.code < 500) or attempt == 3 \
                        or "insufficient_quota" in message:
                    sys.exit(f"OpenAI answers {error.code}: {message}")
                time.sleep(5 * 2**attempt)
        self.input += answer["usage"]["input_tokens"]
        self.output += answer["usage"]["output_tokens"]
        text = "".join(part.get("text", "") for item in answer["output"]
                       if item["type"] == "message" for part in item["content"])
        if answer["status"] != "completed" or not text:
            sys.exit(f"No complete answer: {json.dumps(answer)[:2000]}")
        return {entry["id"]: entry[field] for entry in json.loads(text)["blocks"]}

    def cost(self):
        return (self.input * self.args.price[0] + self.output * self.args.price[1]) / 1e6


def numbered(texts):
    return "\n\n".join(f"[{i}]\n{text}" for i, text in texts.items())


def rephrase(path, model):
    """Rewrite a page in place; returns a line about it."""
    source = path.read_text(encoding="utf8")
    lines = source.split("\n")
    found = dict(enumerate(blocks(lines)))
    new = model.ask(
        REWRITE + rules(),
        f"# The page\n\n{source}\n\n# Its text blocks\n\n"
        + numbered({i: b.text for i, b in found.items()}),
        "rewritten_blocks", "text")
    new = {i: text for i, text in new.items()
           if i in found and text.split() != found[i].text.split()}
    proposed = len(new)
    for i in list(new):
        lost = problems(found[i], new[i])
        if lost:
            print(f"  {path}:{found[i].start + 1}: not taken, changes {', '.join(lost)}")
            del new[i]
    if new:
        differ = model.ask(COMPARE, "\n\n".join(
            f"[{i}]\nOld: {found[i].text}\nNew: {text}" for i, text in new.items()),
            "changed_meaning", "difference")
        for i, why in differ.items():
            if new.pop(i, None) is not None:
                print(f"  {path}:{found[i].start + 1}: not taken, {why}")
    for i in sorted(new, reverse=True):
        lines[found[i].start:found[i].end] = found[i].lines(new[i])
    path.write_text("\n".join(lines), encoding="utf8")
    return f"{path}: {len(found)} blocks, {proposed} rewritten, {len(new)} taken"


def estimate(path):
    """Tokens of a page, at 4 characters per token: (input, output)."""
    source = path.read_text(encoding="utf8")
    text = sum(len(b.text) for b in blocks(source.split("\n"))) / 4
    # The page and its blocks; then, if half of the text is rewritten, both versions of it.
    # Reasoning is billed as output, too: about 3000 tokens per page.
    given = len(REWRITE + rules() + COMPARE) / 4 + len(source) / 4 + text + text
    return given, text / 2 + 3000


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("pages", nargs="+", type=Path)
    parser.add_argument("--model", default="gpt-6.3-astra")
    parser.add_argument("--effort", default="medium", help="reasoning effort (default: medium)")
    parser.add_argument("--price", nargs=2, type=float, default=(8, 40), metavar=("IN", "OUT"),
                        help="USD per million input and output tokens (default: 8 40)")
    parser.add_argument("--estimate", action="store_true", help="only estimate the cost")
    args = parser.parse_args()
    model = Model(args)
    if args.estimate:
        for path in args.pages:
            given, returned = estimate(path)
            before = model.cost()
            model.input += given
            model.output += returned
            print(f"{path}: about ${model.cost() - before:.2f}")
    else:
        if not os.environ.get("OPENAI_API_KEY"):
            sys.exit("OPENAI_API_KEY is not set")
        for path in args.pages:
            if subprocess.run(["git", "diff", "--quiet", "HEAD", "--", path]).returncode:
                sys.exit(f"{path} has changes that are not committed: review them first")
            before = model.cost()
            line = rephrase(path, model)
            print(f"{line}, ${model.cost() - before:.3f}", flush=True)
    print(f"{len(args.pages)} pages, {model.input:.0f} input and {model.output:.0f} output "
          f"tokens, ${model.cost():.2f}")


if __name__ == "__main__":
    main()
