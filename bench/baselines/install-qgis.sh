#!/usr/bin/env bash
# Install QGIS (headless PyQGIS) for the qgis baseline at the version the benchmark pins.
#
#   sudo bench/baselines/install-qgis.sh       # Ubuntu 24.04 (noble): distribution packages, exact versions
#
# Elsewhere install QGIS 3.34 with its Python bindings yourself and point LA_QGIS_PYTHON at the
# Python that imports `qgis.core` (results may differ slightly with another Qt or QGIS build).
# Pins (the versions the published results were produced with): QGIS 3.34.4 (Ubuntu package
# 3.34.4+dfsg-4build2), Qt 5.15.13 from the same release. About 200 packages, 950 MB.
# Licenses: QGIS GPL-2+, Qt LGPL-3 (benchmark tooling only).
set -euo pipefail

if ! command -v apt-get >/dev/null 2>&1 || ! grep -q '^VERSION_CODENAME=noble$' /etc/os-release 2>/dev/null; then
  echo "install-qgis.sh: needs Ubuntu 24.04 (noble); elsewhere install QGIS 3.34 and set LA_QGIS_PYTHON" >&2
  exit 1
fi
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --allow-downgrades \
  python3-qgis=3.34.4+dfsg-4build2 \
  qgis-providers=3.34.4+dfsg-4build2

QT_QPA_PLATFORM=offscreen /usr/bin/python3 -c 'from qgis.core import Qgis; print("qgis", Qgis.version())'
