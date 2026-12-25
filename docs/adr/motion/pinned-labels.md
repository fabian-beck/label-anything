# Pinned labels

With `warm_start.pin` labels keep their boxes exactly while a view is panned, whatever
their priority, and the solve only adds labels around them. After a zoom, `pin: "yield"`
keeps the labels that still fit at their items, giving way only to more important ones.

## Context
A pan changes nothing about a map but the part in view, so every label could stay where it
is. Warm starts prefer that but do not promise it (ADR motion/warm-starts): a more
important item that comes into view takes its place first.

## Decision
Spec §10.1:
- **`pin: true`**: every item takes its warm-start box first, with its leader, where the
  hard rules still allow it, and nothing later moves or removes it; a `keep_with` set as a
  whole. A more important item whose place it holds waits for a solve without `pin: true`.
- **The region map does not unpin a label** (ADR obstacles/regions): its cells move with
  the view, and a box at the limit of a quarter in other regions would lose its place to a
  one-pixel pan. The same holds for whether a name beside its area reads as that area's.
- **Nor does `placement.own_nearest`** (ADR placement/unlabeled-points): the mark a label
  is measured against comes into view, or nears it as the marks grow with the map.
- **`pin: "yield"`**, after a zoom: the items that had a label take their boxes first, band
  by band, so a label whose box no longer holds is placed anew before a less important one
  keeps its box; newcomers take what is left.
- **`pin: false`** on a label, as one on a leader after a zoom: it takes its cheapest place,
  its old one among them, instead of its old one first. A pinned solve has no local search
  that would find it a better place later. The items that had a label still come before the
  others, or two items would take turns in one place, solve by solve.
- **No other candidates for a label sure to be pinned**, one whose box no other pinned label
  can be in the way of. With `pin: true` nothing would use them, and most labels of a panned
  map are sure: half the time of such a solve went into their candidates.
- **The map helpers** pin after a pan and yield after a zoom by default. They also yield
  when the text or the priority of an item changes: on a resting map no zoom would come to
  label the item that a user has picked. Rows that come do not make them yield: an app that
  loads the rows of the view after each pan would move labels with every pan.
- **The playground's maps have zoom levels**, a factor √2 apart. While a map is zoomed it is
  solved at these scales only: zooming in at each of them in turn with `pin: true` from the
  one before (labels on leaders are free), zooming out from the labels the level had on the
  way in. A country's name outside it goes inside once there is room at the country's middle:
  kept at its place, half of these names stayed outside a country they now fit into. When the
  zoom ends, one pinned solve of the view fills the room left. Each item may
  be labeled from a level on that follows from its importance (a country also where its name
  fits inside), so that a pinned minor label does not hold the room of what comes later.

## Consequences
While a view is panned, no label moves and none is lost, but for the labels in a margin,
which stay there and follow their anchors along it. The layout depends on the way the
view came, and with `pin: true` a more important newcomer can be without a label until the
next zoom. A pinned label may stand nearer to another item's mark than to its own.

Zoom levels cut the labels that move, or go and come back, in a zoom by 11 and back from
215 to 4 on the atlas of papers and from 198 to 83 on the world map with all its countries,
where names leave their leaders on the way in and return to them on the way out.

## Alternatives
- **A high `weights.stability`**: a more important newcomer still takes its place first.
- **`pin: true` after a zoom as well**: a less important label keeps a place that a more
  important one needs. (With zoom levels it had that place at a smaller scale too.)
- **Settings alone** for the zoom (`weights.stability`, fewer solves, longer delays before
  labels change): each solve is still for a scale of its own, and only delays that hide a
  third of the labels or more calm the zoom.
- **A freed label takes its old place first**, like the labels of a solve without a pin: a
  quarter fewer labels change in a zoom of the world map, and twice as many stay on leaders.
- **Leaving out levels** when zooming in fast: labels then move on the way out.
- **Giving way to newcomers too**: zooming out, the items that come into view push the
  labels shown aside.
- **Letting a more important newcomer remove a pinned label after a pan**: the label comes
  back elsewhere at the next solve, a move in two steps.
