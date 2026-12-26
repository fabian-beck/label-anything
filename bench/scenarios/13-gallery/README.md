# 13 — Pictures of the Gallery

**What.** The pictures of the documentation's [Gallery](../../../docs/gallery.md): charts,
photographs, networks, maps, and three animations. The other scenarios are
regression problems, large and drawn plainly, to find what breaks. These are made to be
looked at: a chart or map as someone would publish it, each showing one thing the labeling
does, at the size the page shows it.

| module | pictures |
|---|---|
| `charts.py` | `bubbles`, `line-ends`, `slopes`, `volcano`, `raster` (the chart given as an image), `atlas`, `treemap`, `phases` (a phase diagram), `driving` (a connected scatterplot) |
| `photos.py` | `portrait`, `rocket` |
| `networks.py` | `characters`, `ties` (numbers along edges), `imports` |
| `maps.py`, `monaco.py` | `europe`, `world`, `monaco`, `ranking-strict` and `ranking-prefix` |
| `sky.py` | `stars`, light on dark |
| `motion.py` | the animations `zoom`, `layout`, `drag`: sequences of frames, one for every solve |

`style.py` holds what they share: sizes, colors, axes, legends. `bench/gallery.py` gives the
pictures their order and titles, `bench/picture.py` draws them, and `bench/motion.py` draws the
animations. A new picture is a config here and a `Fig` there.
The code under a picture is made from its problem (`bench/excerpt.py`); `Fig.data` names its lists.

**Rules for a picture.** One thing to show, named in the title. At most five colors, each
explained by a legend or carrying no meaning of its own. Everything that is not a mark or a
label stays pale. No label left out without a visible reason. A map fills its rectangle, or
its border is drawn and what lies beyond it is named.

**Rules for an animation.** It runs as an app would: about ten solves per second, each
warm-started, and `LabelMotion` with its defaults between them. It lasts at most 15 s, rests
where there is something to read, and starts over without a jump (or fades).

**On a phone** the page shows pictures of its own, 400 px wide: the same data with fewer names, or
turned upright. `build.py` runs every module twice and writes them to `bench/out/phone`; what
differs is in the modules as `S.pick(page, phone)`. Look at both after a change, the page also at
390 px.

**Data.** Those of scenarios 01 to 09, the playground's `atlas.json`, and the stars of d3-celestial
([LICENSE.md](LICENSE.md)); the curves of `phases` are published equations. The Monaco extract ends
at the national border. The map is turned so that the country fills the rectangle; the
border is drawn, and France is a plain grey area.

**Run** (from the repository root): `python -m bench.scenarios fetch 13 && python -m
bench.scenarios build 13`, then `python -m bench.gallery
--engine rust/target/release/label-anything` (the animations need `npm ci && npm run build`).
`python bench/scenarios/13-gallery/build.py charts` builds one module.
