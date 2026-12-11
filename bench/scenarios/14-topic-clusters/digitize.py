"""Digitize the screenshot of a topic view of hotel reviews into ``view.json`` (provenance only).

The screenshot (1342 × 747 px) shows a 2-D embedding of statements from hotel reviews: a cloud
of small grey points, the statements of the selected *outlier topics* as coloured dots (one hue
per topic) and a name per topic, printed at the centroid of its statements — in the topic's hue
for the selected topics, in grey for the others.

    python bench/scenarios/14-topic-clusters/digitize.py screenshot.png \
        -o bench/scenarios/14-topic-clusters/view.json

What it reads off the plot (right of the sidebar), in screenshot px:

* **dots**: the hues are steps of a rainbow scale, dots pure (largest channel 255), names the same
  hue darker (163), both lightened where a name's white halo or a fading lies over them, so a
  pixel's hue and darkness say what it is and whose. The dots of a hue are found one by one: the
  disc that holds the most pixels of the hue not yet taken and the least white (dots hide each
  other under white rings);
* **names**: typed in below per hue, as printed; two topics whose names the view does not print
  have theirs from the sidebar, where the hue marks the topic. A hue without a name is a cluster
  of dots only (its name is hidden or lies beyond the view);
* **printed names**: the box of the name's pixels (two typed in, ``MANUAL``), and whether it is
  printed in full strength, faded, or cut by the statement panel;
* **grey names**: typed in below with a window each; the box of the dark grey pixels in it, or the
  window itself for a name too faint or too overlapped to measure (``exact: false``), or cut by
  the statement panel (``CUT_GREY``);
* **cloud**: the centres of the small grey specks;
* **overlays**: the rectangles the interface puts over the plot, typed in below.

``build.py`` uses only ``view.json``; this script documents where it comes from.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

PLOT = (336, 42, 1342, 747)
OVERLAYS = {"statement panel": (935, 512, 1306, 742), "reset button": (1284, 53, 1314, 83),
            "sidebar handle": (336, 380, 352, 422)}
DOT_R = 4.9
STEPS = 150                           # hue steps round the colour wheel (25 per sextant)
# hue step: the topic's name as printed; "sidebar": not printed in the plot, named by the sidebar's entry
# of that hue; "cut": the statement panel hides the end of the name (it may be longer)
NAMES = {
    6: "Old dirty mattresses", 9: "Weather and exposure", 12: "Fire escape stairs", 24: "Door slamming noise",
    27: "Dirty stained bedding", 39: "Long check-in lines", 45: "Door lock issues", 48: "Missing soap amenities",
    51: "Feather bedding", 54: "Unresolved AC issues", 66: "TV signal issues", 69: "Mould and spray issues",
    72: "Short stay", 75: "Fan and heater issues", 93: "Cramped bed layout", 96: "Room temperature issues",
    99: "Poor restaurant food", 105: "No upgrade for gold", 108: "TV channel issues", 111: "Curtains let in light",
    114: "Limited storage space", 120: "Paid snacks and drinks", 126: "Outdated check-in fees",
    129: "Porn and wrong channels", 132: "See-through frosted glass", 141: "Limited minibar drinks",
}
SIDEBAR = {45, 48}
CUT = {51, 72}
# printed names the pixels of the hue do not give: one faded to a trace, one printed over its own dots
MANUAL = {6: (742, 604, 861, 617), 141: (837, 164, 973, 174)}
# grey names: window (x0, y0, x1, y1) around the printed text, and whether its box is measured (True)
# or the window is the box (False: faint, or under another name); FADED: printed lighter than the others
GREY = {
    "Missing Tea Coffee Facilities": ((940, 72, 1125, 91), True),
    "Rude unhelpful staff": ((633, 116, 765, 136), True),
    "Expensive minibar drinks": ((821, 140, 974, 153), False),
    "Missing Minibar Facilities": ((857, 148, 1012, 160), False),
    "Reception service issues": ((563, 168, 722, 187), True),
    "Water and sauna fees": ((828, 212, 968, 230), True),
    "Extra Charges": ((630, 218, 723, 237), True),
    "Overpriced tourist trap": ((745, 231, 891, 250), True),
    "Paid lobby toilets": ((454, 235, 567, 255), True),
    "Overcrowded chain hotel": ((696, 266, 855, 284), True),
    "Large dated hotel": ((756, 304, 862, 316), False),
    "Disappointing hotel experience": ((744, 313, 933, 327), False),
    "Paid rooftop access": ((499, 307, 621, 320), False),
    "Air conditioning issues": ((947, 392, 1095, 412), True),
    "Housekeeping and noise": ((595, 405, 753, 425), True),
    "Bathroom door locks": ((464, 505, 592, 518), False),
    "Lack of privacy": ((582, 517, 675, 531), False),
    "Bathroom privacy issues": ((477, 538, 636, 558), True),
    "Thin Small Towels": ((718, 640, 831, 653), False),
    "Shower flooding room": ((567, 654, 710, 674), True),
    "Shower flooding": ((600, 673, 701, 687), False),
    "Pillow and bedding shortage": ((786, 703, 960, 716), False),
}
FADED = {"Missing Tea Coffee Facilities", "Missing Minibar Facilities", "Extra Charges", "Paid rooftop access",
         "Thin Small Towels", "Shower flooding"}
# the statement panel hides its end ("Pillow and bedding shor"): the ending is a guess, the window as wide as the
# whole name would print
CUT_GREY = {"Pillow and bedding shortage"}


def disc(r: float) -> np.ndarray:
    n = int(np.ceil(r))
    y, x = np.mgrid[-n:n + 1, -n:n + 1]
    return (x * x + y * y <= r * r).astype(float)


def find_dots(own: np.ndarray, white: np.ndarray) -> list[tuple[float, float]]:
    """Centres of the dots of one hue: ``own`` its pixels, ``white`` the plain ground."""
    taken = np.zeros_like(own)
    ringed = np.zeros_like(own)
    yy, xx = np.mgrid[0:own.shape[0], 0:own.shape[1]]
    out = []
    while True:
        score = (ndimage.convolve((own & ~taken).astype(float), disc(DOT_R - 0.4), mode="constant")
                 - 0.7 * ndimage.convolve((white & ~ringed).astype(float), disc(DOT_R - 0.9), mode="constant"))
        i = int(np.argmax(score))
        cy, cx = divmod(i, own.shape[1])
        if score[cy, cx] < 14:
            return sorted(out)
        d2 = (xx - cx) ** 2 + (yy - cy) ** 2
        seen = own & ~taken & (d2 <= (DOT_R + 0.6) ** 2)
        if seen.sum() >= 55:          # (nearly) the whole dot shows: its centre of mass
            x, y = float(xx[seen].mean()) + 0.5, float(yy[seen].mean()) + 0.5
        else:
            x, y = cx + 0.5, cy + 0.5
        out.append((round(x, 1), round(y, 1)))
        taken |= d2 <= (DOT_R + 0.7) ** 2
        ringed |= d2 <= (DOT_R + 1.7) ** 2


def digitize(path: Path) -> dict:
    a = np.asarray(Image.open(path).convert("RGB")).astype(float)
    x0, y0, x1, y1 = PLOT
    a = a[y0:y1, x0:x1]
    h, w = a.shape[:2]
    over = np.zeros((h, w), bool)
    for ox0, oy0, ox1, oy1 in OVERLAYS.values():
        over[max(0, oy0 - y0):oy1 - y0, max(0, ox0 - x0):ox1 - x0] = True
    mn, mx = a.min(axis=2), a.max(axis=2)
    with np.errstate(divide="ignore", invalid="ignore"):
        v = np.nan_to_num((a - mn[..., None]) / (255 - mn[..., None]) * 255)      # the colour without the white
    vmax = np.where(v.max(axis=2) > 0, v.max(axis=2), 1.0)
    r, g, b = v[..., 0], v[..., 1], v[..., 2]
    hue = np.where(v.max(axis=2) == r, ((g - b) / vmax) % 6,
                   np.where(v.max(axis=2) == g, (b - r) / vmax + 2, (r - g) / vmax + 4)) * STEPS / 6
    step = np.round(hue).astype(int) % STEPS
    strength = 255 - mn                # how much of the colour a pixel has
    coloured = (mx - mn > 25) & ~over
    is_dot = coloured & (strength > 90) & (vmax > 235)
    is_name = coloured & (strength > 25) & (vmax > 140) & (vmax < 186)
    white = (mn > 225) & ~over

    def near(k: int) -> np.ndarray:
        return np.abs((step - k + STEPS // 2) % STEPS - STEPS // 2) <= 1

    hues = sorted({int(k) for k in np.unique(step[is_dot])} | set(NAMES))
    clusters = []
    for k in hues:
        if k % 3:
            continue
        dots = find_dots(is_dot & near(k), white)
        name = NAMES.get(k)
        if not dots and name is None:
            continue
        c = {"name": name, "hue": k, "dots": [[x + x0, y + y0] for x, y in dots], "label": None, "printed": None}
        text = is_name & near(k)
        lab, n = ndimage.label(ndimage.binary_dilation(text, structure=np.ones((5, 13), bool)))
        if name is not None and k not in SIDEBAR and n:
            sizes = ndimage.sum(text, lab, range(1, n + 1))
            word = text & (lab == int(np.argmax(sizes)) + 1)
            rows = word.sum(axis=1)
            word[rows < 0.04 * rows.max()] = False     # stray pixels of the hue above and below the line
            ys, xs = np.nonzero(word)
            c["label"] = list(MANUAL.get(k, (int(xs.min()) + x0, int(ys.min()) + y0, int(xs.max()) + 1 + x0,
                                             int(ys.max()) + 1 + y0)))
            full = float(np.percentile(strength[ys, xs], 90))
            c["printed"] = "cut" if k in CUT else ("full" if full > 250 else "faded")
        elif name is not None:
            c["printed"] = "hidden"
        clusters.append(c)

    grey = (mx - mn < 14) & ~over
    lum = a.mean(axis=2)
    lab, n = ndimage.label(grey & (lum < 236), structure=np.ones((3, 3)))
    sizes = ndimage.sum(np.ones_like(lab), lab, range(1, n + 1))
    letters = np.isin(lab, np.nonzero(sizes >= 9)[0] + 1)
    context = []
    for name, ((wx0, wy0, wx1, wy1), measured) in GREY.items():
        box = [wx0, wy0, wx1, wy1]
        m = letters[wy0 - y0:wy1 - y0, wx0 - x0:wx1 - x0]
        if measured:
            ys, xs = np.nonzero(m)
            box = [int(xs.min()) + wx0, int(ys.min()) + wy0, int(xs.max()) + 1 + wx0, int(ys.max()) + 1 + wy0]
        context.append({"name": name, "label": box, "exact": measured,
                        "printed": "cut" if name in CUT_GREY else "faded" if name in FADED else "full"})
    specks = np.isin(lab, np.nonzero(sizes <= 6)[0] + 1)
    sl, sn = ndimage.label(specks, structure=np.ones((3, 3)))
    cloud = sorted((int(round(x)) + x0, int(round(y)) + y0)
                   for y, x in ndimage.center_of_mass(specks, sl, range(1, sn + 1)))
    return {"source": "screenshot of a topic view of hotel reviews (\"Hotel: Negative Outlier Topics\"), "
                      "supplied by the project's maintainer, 2026-12-11",
            "units": "screenshot px",
            "plot": list(PLOT), "overlays": [{"name": n, "rect": list(r)} for n, r in OVERLAYS.items()],
            "dot_radius": DOT_R, "hue_steps": STEPS,
            "clusters": clusters, "context": context, "cloud": [c for p in cloud for c in p]}


def dumps(doc: dict) -> str:
    """JSON with one cluster, name or overlay per line and the cloud wrapped."""
    def row(o):
        return json.dumps(o, ensure_ascii=False, separators=(", ", ": "))

    cloud = doc["cloud"]
    lines = [", ".join(str(c) for c in cloud[i:i + 30]) for i in range(0, len(cloud), 30)]
    head = {k: v for k, v in doc.items() if k not in ("overlays", "clusters", "context", "cloud")}
    out = ["{"] + [f" {json.dumps(k)}: {row(v)}," for k, v in head.items()]
    for key in ("overlays", "clusters", "context"):
        out += [f" {json.dumps(key)}: ["] + [f"  {row(o)}{',' if i + 1 < len(doc[key]) else ''}"
                                             for i, o in enumerate(doc[key])] + [" ],"]
    out += [' "cloud": ['] + [f"  {ln}{',' if i + 1 < len(lines) else ''}" for i, ln in enumerate(lines)] + [" ]", "}"]
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("screenshot")
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args(argv)
    doc = digitize(Path(args.screenshot))
    Path(args.out).write_text(dumps(doc), encoding="utf-8")
    named = [c for c in doc["clusters"] if c["name"]]
    print(f"{len(named)} named clusters ({sum(len(c['dots']) for c in named)} dots), "
          f"{len(doc['clusters']) - len(named)} without a name, {len(doc['context'])} grey names, "
          f"{len(doc['cloud']) // 2} cloud points")
    return 0


if __name__ == "__main__":
    sys.exit(main())
