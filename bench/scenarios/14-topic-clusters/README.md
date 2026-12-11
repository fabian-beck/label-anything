# 14 — Topic names in a point cloud

**What.** A topic view of hotel reviews, reconstructed from a screenshot: statements from
the reviews in a 2-D embedding, drawn as a cloud of small grey points. The statements of
the selected *outlier topics* are coloured dots, one hue per topic, and every topic has a
short name such as *TV signal issues*. The view prints each name centred on the centroid
of its statements — in the topic's hue for the selected topics, in grey for the others —
fades some names and hides others where they collide.

**Why.** A label names a group of points, not one point: it belongs beside its cluster, not
on the dots it names and not nearer to a neighbouring cluster. Clusters lie next to each
other and their names are five to ten times as wide as a cluster. Around them, the grey
names say what the cloud is about: they sit where their topic is, make way for the
outlier topics and are left out where there is no room.

**Data.** `view.json`, digitized by `digitize.py` from the screenshot (screenshot px): the
dots by hue, the names as printed with their boxes and whether the view prints them in
full strength, faded, cut or not at all, the grey names, the cloud's points and the
rectangles the interface lays over the plot. Nothing is fetched; see `LICENSE.md`.
What the screenshot does not show is not in the data:

* *Short stay* and *Feather bedding* are cut by the statement panel and may be longer; of
  the grey *Pillow and bedding shor…* the ending *shortage* is a guess.
* *Missing Minibar Facilities* lies under two other names; its reading is uncertain.
* Five clusters have no readable name (hidden, or beyond the top edge): their dots are
  obstacles. *No upgrade for gold* is printed without a dot in view and one grey name is
  cut by the lower edge: these two are left out.
* A topic often has more statements than dots in view (dots hide each other).

**Behind the panel.** The statement panel covers an eighth of the plot, and the screenshot cannot show what lies under it. So that the panel hides something,
`build.py` puts made-up data there (`BEHIND`): four more dots of *Feather bedding* and two
of *Short stay*, whose clusters the panel's edge cuts, two clusters wholly behind the panel
with made-up names (*Stained carpet floors*, *Slow lift waits*), and the cloud continued
(the strip left of the panel, mirrored). None of it is visible in the view, so the view's
own layout is judged as before. For a layout it means: no name on the panel and no leader
across it — a cluster at the edge is named beside its visible dots, a cluster behind the
panel is not named.

**Configs** (preset `scatter`, Noto Sans Bold at 12.25 px, as wide as the view's names;
canvas 1006 × 705 px, the plot of the screenshot):

| config | items | notes |
|---|---:|---|
| `hotel-outliers` (quick) | 27 | the outlier topics: each cluster of 2 to 9 dots is one mark (a path of discs), its name beside it (`internal: never`), in two lines when it is wider than 10 em |
| `hotel-topics` | 49 | the same and the 22 grey topics as areas, a tier below: a grey name stays within 1.5 em of where the view prints it (the area is that zone) or is left out (model `internal`, no `distant` step in the ladder) |

Every name may take two lines (`wrap.max_lines: 2`). The dots of the clusters without a name (`points`) and the interface's overlays (`panel`)
are hard for labels and leaders. The extent of a grey topic cannot be read off the
screenshot, since its points are grey like all others; the zone of its printed name
stands for it.

**Rendering recipe.** The cloud's points r 0.8 px in light grey, drawn and ignored; dots
r 4.9 px in the topic's hue; the overlays as grey rectangles, slightly transparent. The
renderer draws an item's mark above the background, so the dots behind the panel show.

**The view's own layout.** `build.py` also writes `<config>.published.json`, the layout of
the screenshot as a result: each printed name in one line, its box centred on the printed text (the
cut names from their first letter on), the names the view hides unplaced. Score it like
any result:

```sh
python -m bench.eval bench/out/problems/14-topic-clusters/hotel-topics.json \
    bench/out/problems/14-topic-clusters/hotel-topics.published.json --summary
```

The view prints a name on the dots it names, which the evaluator counts as a label over
its own mark (`own_mark`) for all 23 printed cluster names; positions are as exact as the
digitization (about 1 px).
