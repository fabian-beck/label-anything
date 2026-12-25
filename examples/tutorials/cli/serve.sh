#!/usr/bin/env bash
# The HTTP server (docs/getting-started/cli.md): POST a problem, get the result. Run in a
# copy of examples/tutorials/data with `label-anything` on the PATH.
set -euo pipefail
label-anything serve > serve.log 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for _ in $(seq 100); do curl -sf http://127.0.0.1:7077/health > /dev/null && break; sleep 0.1; done

# --8<-- [start:serve]
# in another terminal: label-anything serve
curl -s --data-binary @../problems/shapes.json http://127.0.0.1:7077/place \
    -o served.result.json
# --8<-- [end:serve]
curl -s --data-binary @../problems/shapes.json http://127.0.0.1:7077/validate
echo
grep -q '"placements"' served.result.json
code="$(curl -s -o /dev/null -w '%{http_code}' --data-binary '{"items": [{}]}' http://127.0.0.1:7077/place)"
test "$code" = 422
