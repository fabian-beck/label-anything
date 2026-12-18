"""python -m bench.compare {build,run,page} ...

    build                      write the problems to bench/out/compare/ (the data: python -m bench.scenarios fetch)
    run --engine PATH [...]    every method on every problem -> bench-report/compare/ (see bench/compare/run.py)
    page [DIR]                 rebuild page.json of an existing run (default bench-report/compare)
"""
from __future__ import annotations

import os
import sys

# every method on one thread: before numpy (and its BLAS) is loaded
for _k in ("RAYON_NUM_THREADS", "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS",
           "VECLIB_MAXIMUM_THREADS"):
    os.environ[_k] = "1"


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] not in ("build", "run", "page"):
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    if cmd == "build":
        from .problems import build

        print(f"{build()} problems")
        return 0
    if cmd == "run":
        from .run import main as run

        return run(rest)
    from pathlib import Path

    from ..common import paths
    from ..common.jsonio import read_json
    from .page import write_page

    out = Path(rest[0]) if rest else paths.COMPARE_REPORT
    print(write_page(out, read_json(out / "results.json")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
