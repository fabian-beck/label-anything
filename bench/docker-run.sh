#!/usr/bin/env bash
# Entry point of bench/Dockerfile: fetch the data (verified by SHA-256; kept in the bench/data
# volume) and build the problems into the bench/out volume (the slow derived data is cached in
# bench/data, so a rebuild takes under a minute). Then run
#   * the benchmark (bench/compare): Label Anything and the eight other tools, into bench-report/compare,
#   * the pictures of the documentation's Gallery page (bench/gallery.py), into bench-report/gallery,
#   * the regression suite with the Rust engine, the reference solvers and the performance targets,
#     into bench-report. Arguments are appended to bench/run.py's.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

py=bench/.venv/bin/python
"$py" -m bench.scenarios fetch
"$py" -m bench.scenarios build
"$py" -m bench.compare build
"$py" -m bench.compare run --engine rust/target/release/label-anything --require-tools \
  --out bench-report/compare
"$py" -m bench.gallery --engine rust/target/release/label-anything --out bench-report/gallery
exec "$py" bench/run.py --suite quick --engine rust/target/release/label-anything --references \
  --perf --out bench-report "$@"
