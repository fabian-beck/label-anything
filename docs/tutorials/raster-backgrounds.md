# Labels over an image

When the background is an image (a chart exported as PNG, a map tile, a photo), labels
avoid what it shows. A **mode** gives each pixel a value between 0 and 1, and `avoid`
weighs the result like any other obstacle class.

| Mode | A pixel counts by | Typical image |
|---|---|---|
| `ink` (default) | its colour distance from the background colour | charts, line art, maps on a plain background |
| `alpha` | its opacity | a transparent overlay layer |
| `cost` | its darkness (1 − luma), or brightness with `cost.invert` | density maps, heatmaps, hand-painted cost |
| `classmap` | its palette colour, one class per colour | flat-coloured maps: water, parks, roads |
| `saliency` | local detail (gradient magnitude and contrast) | photos, illustrations |

Each section below shows the start of a problem and its result.

## ink

The chart of the [outliers tutorial](outliers.md), with ink made **hard**: labels may not
touch a single drawn pixel, not even the dot of their own point. So every label moves away
on a leader, which may cross ink at a cost. One finds no place (the red cross). A
[`mark`](shapes.md#mark-shapes) a little larger than the drawn dot makes room beside it.

```json
--8<-- "examples/tutorials/problems/raster-ink.json:1:10"
```

![ink mode: labels avoid every dot, line and axis](../assets/figures/raster-ink.svg)

`ink.background` is the background colour, by default the most frequent colour of the
image's border. `ink.threshold` sets how different from it a pixel must be to count.

## alpha

A transparent layer: a route and a callout box, with nothing behind them. Every pixel that
is not transparent counts, whatever its colour.

```json
--8<-- "examples/tutorials/problems/raster-alpha.json:1:5"
```

![alpha mode: labels next to the route, off the callout](../assets/figures/raster-alpha.svg)

## cost

A grayscale cost map, where dark is expensive. This one is the density of the scatter
plot's points, so labels drift towards the sparse areas.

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

Render the map without anti-aliasing: an edge pixel that blends two colours may match
neither. Pixels that match no palette colour and are not background count as `ink`. A
palette colour always counts, also where it is the most frequent colour of the border, like
the sea around an island.

## saliency

For photos, where nothing is background: smooth sky is cheap, windows and edges are
expensive.

```json
--8<-- "examples/tutorials/problems/raster-saliency.json:1:6"
```

![saliency mode: labels in the sky rather than on the facades](../assets/figures/raster-saliency.svg)

## Contrast borders

In every mode, labels also avoid straddling a border between light and dark, which is
hard to read. That keeps the labels of Vega, Mizar and Deneb off the picture's edge:

```json
--8<-- "examples/tutorials/problems/raster-contrast.json:1:7"
```

![contrast borders: the labels at the picture's edge lie wholly on the night sky](../assets/figures/raster-contrast.svg)

`"weights": {"contrast": 0}` turns this off.

## The image source

`obstacles.raster` holds one image or a list. The `source` is a file path, a `data:` URL,
or base64 PNG, JPEG or WebP; raw pixels go in `rgba`. An image that does not match the
canvas pixel for pixel, such as a HiDPI screenshot, needs a `scale` (raster pixels per
canvas pixel) and perhaps an `offset` (where its top-left corner lies on the canvas).

In JavaScript, `@label-anything/core` reads PNG only (`@label-anything/wasm` all three).
Decode a JPEG or WebP image first, in browsers with `await decodeAsync(bytes)` of
`@label-anything/raster`, and pass the pixels as the option `raster`
([JavaScript](../reference/javascript.md#raster-pixels-and-files)).

Phones store a portrait photo on its side, with a note how to turn it (the EXIF
orientation). A JPEG file is read upright, as viewers show it.

## In Python

A path with mode options, as in the JSON problems above. The input files are in
[`examples/tutorials/data`](gh:examples/tutorials/data).

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:file"
```

Pixels from memory, a NumPy `uint8` array or a PIL image, go to the engine without a
detour through JSON:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:numpy"
```

Pillow leaves a phone photo on its side, and such an image is taken as it is. Turn it with
`ImageOps.exif_transpose(img)` first, for the engine and for drawing.

Other languages pass pixels the same way: `PlaceOptions.raster` in
[JavaScript](../reference/javascript.md), `backgroundPixels(...)` in
[Java](../reference/java.md), and the `rgba` pointer of `la_place_json` in
[C](../reference/c-go.md).
