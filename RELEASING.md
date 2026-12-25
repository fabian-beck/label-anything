# Releasing

One version covers every package: the crates, the npm packages, the two Python packages
and the JAR. A release is a tag `vX.Y.Z` on `main` whose CI run is green.

## Before the tag

1. **The regression suite.** Run the full suite with every implementation against
   the results of the previous release, and keep its `results.json` with the release
   (`bench/README.md`, *Before a release*). The run must succeed: no result breaks a hard
   rule. Read what got worse since the previous release, and the times against the
   performance targets.
2. **The version.** `node tools/version.mjs --set X.Y.Z` writes it everywhere it is named,
   and today's date into `CITATION.cff`.
3. **The changelog.** Rename *Unreleased* in `CHANGELOG.md` to the version and its date,
   and open a new *Unreleased* section.
4. **The first release only.**
    * Check again that `label-anything` is free on crates.io and PyPI, and create the
      organization `label-anything` on npm, which gives the scope `@label-anything`.
    * Turn on *Private vulnerability reporting* in the security settings of the repository:
      `SECURITY.md` sends reporters there.
    * The site of the tag is the documentation of the release. Replace what it says about
      packages that are not published yet: the note in `docs/getting-started/index.md`, the
      sections *Install* of the pages for Python, JavaScript, Rust and the command line, the
      end of `docs/reference/cli.md`, and the first lines of `CHANGELOG.md`.

## The tag

```sh
git tag -a vX.Y.Z -m "Label Anything X.Y.Z" && git push origin vX.Y.Z
```

The CI run of the tag runs the full regression suite and the benchmark against other
labeling tools; when it succeeds, the Pages workflow publishes the
documentation of the tag and the playground.

## Publishing

Nothing is published automatically yet. From a clean clone of the tagged commit, in this
order (a package needs the ones before it):

```sh
# crates.io (cargo 1.90 or newer): the parts, then the facade, the CLI and the C ABI
(cd rust && cargo publish --workspace --exclude label-anything-py --exclude label-anything-wasm)
# The first release only: crates.io takes five new crates at once and then one every ten
# minutes, so the command above stops after the fifth ("429 Too Many Requests"). The rest:
(cd rust && for p in -render "" -cli -capi; do sleep 600; cargo publish -p label-anything$p || break; done)

# npm: `prepack` builds each package; the WebAssembly package needs its toolchain
# (rustup target add wasm32-unknown-unknown, wasm-bindgen-cli at the version of Cargo.lock)
npm ci
for p in text svg raster core cli wasm extras; do npm publish -w @label-anything/$p || break; done

# PyPI: the engine, then the plotting helpers (each needs the other at the same version)
maturin sdist -m rust/crates/la-py/Cargo.toml --out dist
python -m build bindings/python-extras --outdir dist
twine upload dist/*
```

Then create the GitHub release of the tag with the changelog section as its text.

**When a step fails.** No registry takes the same version twice, and a tag that was pushed
stays where it is. Go on from the tagged commit with the packages that are missing. If the
commit itself is at fault, fix it on `main` and release the next patch version with every
package. The packages of a release need each other at exactly its version, so nobody gets a
mix in the meantime.

## Not automated yet

* **Wheels for every platform.** The commands above upload only the source distribution
  of `label-anything`, which needs a Rust toolchain to install. A release needs abi3
  wheels for Linux (manylinux and musllinux, x86-64 and aarch64), macOS (x86-64 and
  arm64) and Windows, built in a workflow and uploaded with PyPI's trusted publishing.
* **The JAR.** Maven Central asks for a sources JAR, a Javadoc JAR and signatures, which
  `bindings/java/pom.xml` does not produce yet, and the JAR bundles the native library of
  the machine that builds it only. A release needs the library built for every platform
  and collected into one JAR.
* **Binaries of the command line** and of `liblabelanything` attached to the GitHub
  release. On Linux, programs look for the shared library under its name with the version,
  `liblabelanything.so.X.Y.Z`; the linker looks for `liblabelanything.so`, a link to it.

Wheels, JARs and binaries contain the code of other crates, whose licenses ask for a notice
in every copy. Put the output of `node tools/check-licenses.mjs --notices <crate>` into each of
them, as the build of `@label-anything/wasm` does (`wasm/THIRD-PARTY-LICENSES.txt`).
