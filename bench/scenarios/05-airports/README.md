# 05 — Airports on an SVG world map

**What.** The world's served airports labeled by IATA code, or by city name in the Europe
view, over a world map drawn here from country outlines; priority = traffic.

**Why.** Thousands of anchors with strongly clustered density over a real SVG map: tests SVG
background classification (`areas` ignored, `lines` soft, `text` hard), priority-driven
omission and the cartographic position order (preset `map`). The hub maps let a label cover
the mark of a less important item (`avoid.label.lower_items`, spec §4.4), so that the dots
of small airports do not block the hubs.

**Data.** OpenFlights airports and routes (ODbL) and Natural Earth countries and disputed
areas (public domain; [LICENSE.md](LICENSE.md)). Borders are the internationally recognized
ones (`bench/common/borders.py`); city names are corrected to their usual English names
(`airports.CITY_NAMES`).

**Configs** (`build.py` describes them): `world-iata-300-none` (quick),
`europe-names-400-svg`, `europe-hubs-svg`, `world-hubs-100-svg`.

**Run** (from the repository root): `python -m bench.scenarios fetch 05 && python -m
bench.scenarios build 05`, then `python bench/run.py --suite full --scenario 05`.
