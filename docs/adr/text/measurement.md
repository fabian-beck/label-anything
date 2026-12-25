# Text measurement

A bundled font and a simple shaper that adds integers give bit-identical text widths in
Rust and TypeScript; prepared texts make the width of any line constant-time, and label
boxes fit the ink of their text.

## Context
Text widths must agree between Rust and TypeScript, the browser and WebAssembly packages
must stay small, and wrapping measures many candidate lines per label. A box from the
font's ascender to its descender put a label above or below its mark about twice as far
from it as one beside it.

## Decision
- **Font**: Noto Sans Regular and Bold, subset to Latin, Greek and Cyrillic, embedded as
  metrics only (about 90 KB per weight; the TypeScript package leaves out the tables that
  only full shaping reads, 55 KB per weight remain).
- **Simple shaping** (spec §5.2): advances and pair kerning summed as integers in font
  units, so widths are bit-identical. Full shaping for complex scripts exists in Rust only
  (`text.shaping`); TypeScript uses simple shaping unless the host measures the text.
- **Prepared texts**: since simple shaping only adds, prefix sums give the width of any
  line in constant time.
- **Few measurements**: calls of a host and full shaping are slow. The searches of the
  wrapping (spec §5.3) start where a line of average characters would end and measure a few
  lines of about the right length. The limit of 10,000 characters per text keeps every
  script within about a second.
- **Ink boxes**: a text box spans the ink of its lines plus the padding, from the bounds of
  the glyphs: the headers of TrueType outlines, or a table that the bundled fonts carry in
  their place. CFF fonts, whose bounds need the outlines drawn, and host measurement keep
  the ascent and descent.
- **One height inside marks**: inside a mark and on a line, a text is centered by its
  capitals and needs the same height whatever its letters: that of a capital with room for a
  descender below and as much above, where accents stand (spec §6.3). By its ink box, a `p`
  or a comma would send one name of a row of bars outside and lift another above its
  neighbors. Areas form no rows: there the ink box decides, as a name outside an area that
  has room for it reads as a mistake.
- **Line breaks** are the few rules of labels, not the Unicode line breaking algorithm:
  spaces, soft hyphens, punctuation and camelCase as in names of code, and CJK characters
  with the characters that may not begin or end a line.

## Consequences
Latin, Greek and Cyrillic labels measure the same everywhere; other scripts need fonts or
measurement from the host. A label above or below its mark stands as close to it as one
beside it, and more labels fit. SVG text obstacles keep boxes from ascender to descender,
since text drawn by others may reach that far.
