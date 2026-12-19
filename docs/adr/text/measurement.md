# Text measurement

A bundled font and a simple shaper that adds integers give bit-identical text widths in
Rust and TypeScript; prepared texts make the width of any line constant-time, and label
boxes fit the ink of their text.

## Context
Text widths must agree between Rust and TypeScript, and the browser and WebAssembly
packages must stay small. Wrapping measures many candidate lines per label. And a box
that spans the font's ascender and descender is taller than its letters: a label above or
below its mark stood about twice as far from it as one beside it.

## Decision
- **Font**: Noto Sans Regular and Bold (SIL OFL 1.1), subset to Latin, Greek and Cyrillic.
  Only a metrics-only copy without outlines is embedded, about 90 KB per weight.
- **Simple shaping** (spec §5.2): character map, advances and pair kerning, summed as
  integers in font units and scaled once at the end, so widths are bit-identical.
- **Full shaping** for complex scripts exists in Rust only (rustybuzz, `text.shaping`).
  TypeScript measures them with simple shaping unless the host measures the text.
- **Prepared texts**: since simple shaping only adds, one pass over a text yields prefix
  sums, and the width of any line of it costs constant time. Host measurement and full
  shaping are called per line.
- **Ink boxes**: a text block spans from the ink top of its first line to the ink bottom
  of its last, plus the padding. The bundled fonts carry each glyph's vertical bounds for
  this; without them (other fonts, full shaping, host measurement) the box keeps the
  ascent and descent.

## Consequences
Latin, Greek and Cyrillic labels measure the same everywhere; other scripts need fonts
from the host. A label above or below its mark stands as close to it as one beside it,
and more labels fit: the economies chart of the home page labeled 174 of 195 countries
instead of 158. SVG text obstacles keep boxes from the ascender to the descender, as text
drawn by others may reach that far.
