#!/usr/bin/env bash
# Label the outliers of a chart (docs/tutorials/outliers.md), with the CLI. Run in a
# copy of examples/tutorials/data with `label-anything` on the PATH.
set -euo pipefail

# --8<-- [start:place]
label-anything place --anchors outliers.csv --labels-col name \
    --background scatter.png --preset scatter \
    -o result.json --debug-svg outliers.svg
# --8<-- [end:place]
test -s outliers.svg

# --8<-- [start:json]
label-anything place outliers.json -o result.json
# --8<-- [end:json]
