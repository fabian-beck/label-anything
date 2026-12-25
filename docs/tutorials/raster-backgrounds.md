# Labels over an image

When the background is an image (a chart as PNG, a map tile, a photo), labels avoid what it
shows. A **mode** gives each pixel a value between 0 and 1, and `avoid` weighs the result
like any other obstacle class.

| Mode | What counts | Typical image |
|---|---|---|
| `ink` (default) | the distance from the background color | charts, line art, maps on a plain background |
| `alpha` | the opacity | a transparent overlay |
| `cost` | the darkness, or the brightness with `cost.invert` | density maps, heatmaps, hand-painted costs |
| `classmap` | the color, one class per palette color | flat-colored maps: water, parks, roads |
| `saliency` | the local detail: gradients and contrast | photos, illustrations |

## ink

The chart of the [outliers tutorial](outliers.md), now with **hard** ink: labels may not
touch a single drawn pixel, not even the dot of their own point. So every label moves away on a
leader, which may cross ink at a cost, and one finds no place (red cross). A
[`mark`](shapes.md#mark-shapes) a little larger than the drawn dot makes room beside it.

```json
--8<-- "examples/tutorials/problems/raster-ink.json:1:5"
  "items": [ ... ]
}
```

![ink mode: labels avoid every dot, line and axis](../assets/figures/raster-ink.svg)

`ink.background` is the background color, by default the most frequent color of the
image's border. `ink.threshold` sets how different from it a pixel must be to count.

## alpha

A transparent layer with a route and a callout box. Every pixel that is not transparent
counts, whatever its color.

```json
--8<-- "examples/tutorials/problems/raster-alpha.json:1:9"
  "items": [ ... ]
}
```

![alpha mode: labels next to the route, off the callout](../assets/figures/raster-alpha.svg)

## cost

A grayscale cost map, where dark is expensive. This one is the density of the scatter
plot's points, so labels drift toward the sparse areas.

```json
--8<-- "examples/tutorials/problems/raster-cost.json:1:11"
  "items": [ ... ]
}
```

![cost mode: labels avoid the dense center](../assets/figures/raster-cost.svg)

Give the class a weight, not `"hard"`, which would block every pixel that is not white.

## classmap

A map in flat colors. Each palette color becomes a class with its own weight: labels never
sit on water, rarely on roads, and do not mind parks.

```json
--8<-- "examples/tutorials/problems/raster-classmap.json:1:17"
  "items": [ ... ]
}
```

![classmap mode: labels on land, off the roads where possible](../assets/figures/raster-classmap.svg)

Render the map without anti-aliasing: an edge pixel that blends two colors may match
neither. Pixels that match no palette color and are not background count as `ink`. A palette
color always counts, even if it is the most frequent color of the border, like the sea around
an island.

## saliency

For photos, where nothing is background: smooth sky is cheap, windows and edges are
expensive.

```json
--8<-- "examples/tutorials/problems/raster-saliency.json:1:10"
  "items": [ ... ]
}
```

![saliency mode: labels in the sky rather than on the facades](../assets/figures/raster-saliency.svg)

## Contrast borders

In every mode, labels also avoid lying across a border between light and dark, where they
are hard to read. Here this keeps Vega, Mizar and Deneb off the picture's edge:

```json
--8<-- "examples/tutorials/problems/raster-contrast.json:1:5"
  "items": [ ... ]
}
```

![contrast borders: the labels at the picture's edge lie wholly on the night sky](../assets/figures/raster-contrast.svg)

`"weights": {"contrast": 0}` turns this off.

## The image source

`obstacles.raster` holds one image or a list. The `source` is a file path, a `data:` URL,
or base64 PNG, JPEG or WebP; raw pixels go in `rgba`. An image that does not match the
canvas pixel for pixel, such as a HiDPI screenshot, needs a `scale` (raster pixels per
canvas pixel). `offset` is where its top-left corner lies on the canvas.

In JavaScript, `@label-anything/core` reads PNG only; `@label-anything/wasm` reads all three.
Decode a JPEG or WebP image first, in a browser with `await decodeAsync(bytes)` of
`@label-anything/raster`, and pass its [pixels](../reference/javascript.md#raster-pixels-and-files).

A JPEG file from a phone is read upright, as viewers show it. An image that you have opened with
Pillow is taken as it is: turn it with `ImageOps.exif_transpose(img)` first, for the engine and
for drawing.

## In Python

A file, as in the first example:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:file"
```

Pixels from memory can be a NumPy `uint8` array or a PIL image. They go to the engine
directly, not through JSON:

```python
--8<-- "examples/tutorials/python/raster_backgrounds.py:numpy"
```

Other languages take pixels, too: `PlaceOptions.raster` in
[JavaScript](../reference/javascript.md), `backgroundPixels(...)` in
[Java](../reference/java.md), and the `rgba` pointer of `la_place_json` in
[C](../reference/c-go.md).
