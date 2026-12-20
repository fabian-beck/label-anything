# Labels over an image

When the background is an image, Label Anything turns its pixels into obstacles: a chart
exported as PNG, a map tile, a photo, a canvas. A **mode** gives each pixel a value
between 0 and 1, and `avoid` weighs the result like any other obstacle class.

| Mode | A pixel counts by | Typical image |
|---|---|---|
| `ink` (default) | its colour distance from the background colour | charts, line art, maps on a plain background |
| `alpha` | its opacity | a transparent overlay layer |
| `cost` | its darkness (1 − luma), or brightness with `cost.invert` | density maps, heatmaps, hand-painted cost |
| `classmap` | its palette colour, one class per colour | flat-coloured maps: water, parks, roads |
| `saliency` | local detail (gradient magnitude and contrast) | photos, illustrations |

Each section below shows the start of a problem from
[`examples/tutorials/problems`](gh:examples/tutorials/problems) and its result.

## ink

The chart of the [outliers tutorial](outliers.md), with ink made **hard**: labels may not
touch a single drawn pixel. Where a point has no free place beside it, its label moves away
on a leader. Leaders cross ink at a cost of 0.5.

```json
--8<-- "examples/tutorials/problems/raster-ink.json:1:10"
```

![ink mode: labels avoid every dot, line and axis](../assets/figures/raster-ink.svg)

* `ink.background`: the background colour, `"#rrggbb"`, or `"auto"` (default), the most
  frequent colour of the image's border.
* `ink.threshold`: how different from the background a pixel must be to count as ink. The
  default, 0.12, ignores the light grey grid lines and counts the grey dots.
* `ink.dilate`: grows the ink by a safety margin of grid cells (default 1).

## alpha

A transparent layer: a route and a callout box, with nothing behind them. Pixels with an
opacity above `alpha.threshold` (0.1) count, whatever their colour.

```json
--8<-- "examples/tutorials/problems/raster-alpha.json:1:5"
```

![alpha mode: labels next to the route, off the callout](../assets/figures/raster-alpha.svg)

The class `route` costs 5: labels stay off the route and the callout box unless there is
no other place.

## cost

A grayscale cost map, where dark is expensive. This one is the density of the scatter
plot's 300 points, so labels drift towards the sparse areas.

```json
--8<-- "examples/tutorials/problems/raster-cost.json:1:7"
```

![cost mode: labels avoid the dense centre](../assets/figures/raster-cost.svg)

Give the class a weight, not `"hard"`. With `"hard"`, any pixel that is not white blocks.

## classmap

A map in flat colours. Each palette colour becomes its own class, with its own weights:
labels never sit on water, rarely on roads, and do not mind parks.

```json
--8<-- "examples/tutorials/problems/raster-classmap.json:1:14"
```

![classmap mode: labels on land, off the roads where possible](../assets/figures/raster-classmap.svg)

* A pixel belongs to the nearest palette colour within `classmap_tolerance`, an OKLab
  distance (0.08).
* Background pixels are skipped, as in `ink`. Other unmatched pixels go to `ink`, or
  nowhere with `"unmatched": "ignore"`.
* A palette entry may map to `"ignore"`.

Anti-aliased edges blend two palette colours and may match neither. Render classmaps
without anti-aliasing, or raise the tolerance.

## saliency

For photos, where nothing is background: smooth sky is cheap, windows and edges are
expensive.

```json
--8<-- "examples/tutorials/problems/raster-saliency.json:1:6"
```

![saliency mode: labels in the sky rather than on the facades](../assets/figures/raster-saliency.svg)

## Contrast borders

In every mode, labels also avoid straddling a border between light and dark, which is
hard to read. Here, `ink` sees only the stars and the moon: the night sky is the raster's
background colour, and the white page is no raster at all. Only the contrast cost keeps
the labels of Vega, Mizar and Deneb off the picture's edge.

```json
--8<-- "examples/tutorials/problems/raster-contrast.json:1:7"
```

![contrast borders: the labels at the picture's edge lie wholly on the night sky](../assets/figures/raster-contrast.svg)

With `"weights": {"contrast": 0}`, they take the first free position instead, across the
edge:

![without the contrast term: three labels half on the page, half on the sky](../assets/figures/raster-contrast-off.svg)

The cost, `weights.contrast`, grows with how much the lightness behind a label varies.
The backdrop is the raster sources over `canvas.background` (white unless you set it).
Lightness is averaged over about half an em, so thin lines and fine texture hardly count.

## The image source

Raster sources go in `obstacles.raster`, one object or a list. The image is the `source`:
a file path, a `data:` URL, or base64 PNG, JPEG or WebP. Raw pixels go in `rgba`, or
[from memory](#in-python) in each language. Three more fields place the image:

* `scale`: raster pixels per canvas pixel, e.g. 2 for a HiDPI screenshot of a 1× canvas;
* `offset`: the canvas position of the image's top-left corner;
* `class`: the obstacle class (default `ink`).

Without a `canvas`, the canvas is the image size divided by `scale`. The pixel values are
averaged into the coverage grid of the class, in cells of about a quarter of the font size.

## In Python

A path with mode options, as in the JSON problems above:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:file"
```

Pixels from memory, a NumPy `uint8` array (H × W × 4, × 3 or grey) or a PIL image, go to
the engine without a detour through JSON:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:numpy"
```

`la.capabilities()` lists the image formats this build decodes:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:capabilities"
```

Other languages pass pixels the same way: `PlaceOptions.raster` in
[JavaScript](../reference/javascript.md), `backgroundPixels(...)` in
[Java](../reference/java.md), and the `rgba` pointer of `la_place_json` in
[C](../reference/c-go.md).

## Exactness

PNG and raw pixels give the same coverage in every implementation
([spec §4.6](../reference/spec.md#46-raster-backgrounds)). JPEG and WebP are decoded by
the platform and may differ by a few pixel values.
