"""Fetch scenario 13 data (sources of scenarios 01 to 09, and the stars)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.fetch import fetch_all  # noqa: E402

SOURCES = ["vega-datasets-3.2.1", "galaxy-volcano-input", "react-native-0.63.5", "scikit-image-0.26.0-sdist",
           "openflights-airports", "openflights-routes", "ne-50m-countries", "ne-50m-disputed", "osm-monaco",
           "d3-celestial-0.7.35"]

if __name__ == "__main__":
    fetch_all(SOURCES)
