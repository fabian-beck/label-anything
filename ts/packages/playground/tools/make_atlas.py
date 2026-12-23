"""Derive data/atlas.json (the atlas of visualization papers) from OpenAlex.

    python3 -m venv VENV && VENV/bin/pip install scikit-learn==1.10.0 umap-learn==0.6.1
    VENV/bin/python -I ts/packages/playground/tools/make_atlas.py WORKS.json

Source: OpenAlex (https://openalex.org, CC0), the articles of the IEEE Transactions on
Visualization and Computer Graphics on data visualization with more than three citations.
OpenAlex has no pinned releases, and its counts grow every day: the committed file is a
snapshot of December 2026. WORKS.json keeps the answer; the script asks OpenAlex only when the
file does not exist.

The map: TF-IDF of titles and abstracts, truncated SVD, UMAP. The topics are clusters of the
map (k-means, so that they do not overlap), named by hand after their most typical terms
(``TOPICS``), with their convex hulls. Four colors tell neighbouring topics apart.
"""
from __future__ import annotations

import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import umap
from sklearn.cluster import KMeans
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer
from sklearn.preprocessing import normalize

OUT = Path(__file__).resolve().parents[1] / "data" / "atlas.json"
FILTER = "primary_location.source.id:S84775595,primary_topic.id:T10799,type:article,cited_by_count:>3"
FIELDS = "id,title,publication_year,cited_by_count,referenced_works,authorships,abstract_inverted_index"
STOP = ("visualization visual data visualizations paper approach present based using use used results new technique "
        "techniques method methods present propose analysis user users study design ieee").split()
NEAR = 0.03  # topics whose hulls come this close are neighbours (of the unit square)

# the most typical term of a cluster: its name
TOPICS = {
    "grammar": "Design & Authoring", "high dimensional": "High Dimensions", "time series": "Time Series & Events",
    "node": "Graphs & Networks", "immersive": "Immersive Analytics", "document": "Text & Documents",
    "video": "ML & Video", "urban": "Urban & Trajectories", "analytics": "Decision Making", "eye": "Eye Tracking",
    "language": "Narrative & Language", "large": "Large-Scale & Genomics", "deep": "Deep Learning",
    "maps": "Maps & Flow", "uncertainty": "Uncertainty & Ensembles", "color": "Color & Perception",
}


def download() -> list[dict]:
    works: dict[str, dict] = {}
    page = 1
    while True:
        q = urllib.parse.urlencode({"filter": FILTER, "select": FIELDS, "sort": "cited_by_count:desc",
                                    "per-page": 200, "page": page})
        with urllib.request.urlopen(f"https://api.openalex.org/works?{q}", timeout=60) as r:
            results = json.load(r)["results"]
        if not results:
            return list(works.values())
        works.update((w["id"], w) for w in results)
        page += 1


def clean(title: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", title)).strip()


def abstract(work: dict) -> str:
    words = [(p, w) for w, ps in (work.get("abstract_inverted_index") or {}).items() for p in ps]
    return " ".join(w for _, w in sorted(words))


def author(work: dict) -> str:
    """The last name of the first author."""
    first = (work["authorships"] or [{}])[0].get("author") or {}
    return first.get("display_name", "").split(" ")[-1]


def hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Andrew's monotone chain."""
    def half(ps):
        h: list[tuple[float, float]] = []
        for p in ps:
            while len(h) > 1 and ((h[-1][0] - h[-2][0]) * (p[1] - h[-2][1])
                                  <= (h[-1][1] - h[-2][1]) * (p[0] - h[-2][0])):
                h.pop()
            h.append(p)
        return h[:-1]
    ps = sorted(set(points))
    return half(ps) + half(ps[::-1])


def distance(a: list, b: list) -> float:
    """Between two disjoint polygons: from a corner of one to a side of the other."""
    def corners(p, q):
        for c in map(np.array, p):
            for s, e in zip(map(np.array, q), map(np.array, q[1:] + q[:1])):
                t = np.clip((c - s) @ (e - s) / ((e - s) @ (e - s)), 0, 1)
                yield float(np.hypot(*(s + t * (e - s) - c)))
    return min(*corners(a, b), *corners(b, a))


def coloring(near: list[set[int]], colors: int = 4) -> list[int]:
    """The first assignment in which no neighbours share a color."""
    out: list[int] = []

    def extend() -> bool:
        if len(out) == len(near):
            return True
        for c in sorted(range(colors), key=lambda c: (out.count(c), c)):
            if all(out[j] != c for j in near[len(out)] if j < len(out)):
                out.append(c)
                if extend():
                    return True
                out.pop()
        return False
    if not extend():
        raise SystemExit(f"no coloring with {colors} colors")
    return out


def main() -> None:
    cache = Path(sys.argv[1])
    if not cache.exists():
        cache.write_text(json.dumps(download()), encoding="utf-8")
    works = [w for w in json.loads(cache.read_text(encoding="utf-8")) if w["title"] and len(w["title"]) > 8]
    texts = [f"{clean(w['title'])} " * 3 + abstract(w) for w in works]
    tfidf = TfidfVectorizer(stop_words=[*ENGLISH_STOP_WORDS, *STOP], min_df=4, max_df=0.3, sublinear_tf=True,
                            ngram_range=(1, 2))
    x = tfidf.fit_transform(texts)
    z = normalize(TruncatedSVD(60, random_state=1).fit_transform(x))
    xy = umap.UMAP(n_neighbors=18, min_dist=0.12, metric="cosine", random_state=4,
                   compatibility_layout=True).fit_transform(z)
    cluster = KMeans(len(TOPICS), n_init=4, random_state=2).fit_predict(xy)
    xy = ((xy - xy.min(0)) / (xy.max(0) - xy.min(0))).round(4)

    terms, mean = np.array(tfidf.get_feature_names_out()), np.asarray(x.mean(0)).ravel()
    names, hulls = [], []
    for c in range(len(TOPICS)):
        own = np.asarray(x[cluster == c].mean(0)).ravel()
        typical = terms[np.argsort(-(own * np.log((own + 1e-9) / (mean + 1e-9))))[:5]]
        if typical[0] not in TOPICS:
            raise SystemExit(f"cluster {c} needs a name in TOPICS: {', '.join(typical)}")
        names.append(TOPICS[typical[0]])
        hulls.append(hull([(float(a), float(b)) for a, b in xy[cluster == c]]))
    near = [{j for j in range(len(hulls)) if j != i and distance(hulls[i], hulls[j]) < NEAR} for i in range(len(hulls))]
    index = {w["id"]: i for i, w in enumerate(works)}
    data = {
        "topics": [{"name": n, "color": k, "hull": h} for n, k, h in zip(names, coloring(near), hulls)],
        # one column per field, in the order of the citations
        "papers": {
            "title": [clean(w["title"]) for w in works],
            "author": [author(w) for w in works],
            "year": [w["publication_year"] for w in works],
            "citations": [w["cited_by_count"] for w in works],
            "topic": [int(c) for c in cluster],
            "x": [float(a) for a in xy[:, 0]],
            "y": [float(b) for b in xy[:, 1]],
            "cites": [[index[r] for r in w["referenced_works"] if r in index] for w in works],
        },
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{OUT.name}: {len(works)} papers, {len(names)} topics, {OUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
