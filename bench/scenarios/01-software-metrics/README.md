# 01 — Software metrics outliers

**What.** A scatterplot of class-level metrics of the Android runtime of React Native 0.63.5
(1,206 classes), with the outliers labeled by their fully qualified class names.

**Why.** A typical software-visualization task: few labels, but very long ones
(`com.facebook.react.uimanager.NativeViewHierarchyManager`), in a dense point cloud whose
points must stay readable; package dots are natural wrap points.

**Data.** The Java sources of the `react-native` npm tarball ([LICENSE.md](LICENSE.md)).
Substitution: instead of the CK tool, whose jar-with-dependencies is not on Maven Central and
whose Eclipse-JDT dependencies cannot be fetched reliably, `CkLite.java` computes CK's
definitions of CBO, RFC, WMC, LOC, NOM and NOF on the JDK's own javac syntax tree, without
type attribution (its header documents the approximation). Building needs a JDK ≥ 11
(`java` on PATH).

**Configs** (`build.py` describes them): `cbo-rfc-10-none` (quick), `cbo-rfc-30-vector`,
`cbo-rfc-100-svg` (wrapped names), `wmc-loc-30-raster`.

**Run** (from the repository root): `python -m bench.scenarios fetch 01 && python -m
bench.scenarios build 01`, then `python bench/run.py --suite full --scenario 01`.
