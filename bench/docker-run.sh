#!/usr/bin/env bash
# Entry point of bench/Dockerfile: fetch the data (verified by SHA-256; kept in the bench/data
# volume) and build the problems into the bench/out volume (the slow derived data is cached in
# bench/data, so a rebuild takes under a minute). Then run
#   * the benchmark (bench/compare): Label Anything and the eight other tools, into bench-report/compare,
#   * the regression suite with the Rust engine, the reference solvers, the gallery and the
#     performance targets, into bench-report. Arguments are appended to bench/run.py's.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

py=bench/.venv/bin/python
"$py" -m bench.scenarios fetch
"$py" -m bench.scenarios build
"$py" -m bench.compare build
"$py" -m bench.compare run --engine rust/target/release/label-anything --require-tools \
  --out bench-report/compare
exec "$py" bench/run.py --suite quick --engine rust/target/release/label-anything --references \
  --gallery --perf --out bench-report "$@"
