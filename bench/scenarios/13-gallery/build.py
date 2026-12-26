"""Build scenario 13: the pictures of the documentation's Gallery.

The other scenarios are regression problems: large, dense and drawn plainly, to find what breaks. These are made to
be looked at: a chart, photograph, network or map as someone would publish it, each showing one thing the labeling
does, at the size the page shows it. ``bench/gallery.py`` gives them their order and titles,
``bench/picture.py`` draws them.

``python bench/scenarios/13-gallery/build.py [PART ...]`` builds only some of the ``PARTS`` (for trying one out; the
manifest then lists only those).

The same pictures for a phone (``style.phone``) go to a directory of their own (``paths.PHONE``): they are for the
page alone, not problems of the regression suite.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common import paths  # noqa: E402
from bench.common.scenario import Writer  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

SCENARIO = "13-gallery"
SOURCES = ["vega-datasets-3.2.1", "galaxy-volcano-input", "react-native-0.63.5", "scikit-image-0.26.0-sdist",
           "openflights-airports", "openflights-routes", "ne-50m-countries", "ne-50m-disputed", "osm-monaco",
           "d3-celestial-0.7.35"]
PARTS = ("charts", "photos", "networks", "maps", "sky", "motion")


def main(only: list[str]) -> None:
    def make(root: Path | None = None) -> None:
        wr = Writer(SCENARIO, "Pictures of the Gallery", SOURCES, root=root,
                    notes="Made for the documentation's Gallery page; the data are those of the other scenarios and "
                          "of the playground.")
        for part in only or PARTS:
            load_module("13", part).build(wr)
        wr.finish()

    make()
    with load_module("13", "style").phone():
        make(paths.PHONE)


if __name__ == "__main__":
    main(sys.argv[1:])
