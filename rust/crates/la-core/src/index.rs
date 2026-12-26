//! Uniform-grid spatial indexes: a static CSR index and a dynamic one (insert/remove).
//!
//! Queries return ids without duplicates in bucket scan order (rows, then columns, then
//! bucket order). That order is a deterministic function of the index's construction and
//! of the sequence of inserts and removals, so it is reproducible across runs and across
//! implementations that mirror these structures.

use crate::geom::Rect;

/// Bucket grid geometry.
#[derive(Clone, Copy, Debug)]
struct Buckets {
    ox: f64,
    oy: f64,
    cell: f64,
    cols: usize,
    rows: usize,
}

impl Buckets {
    fn new(extent: &Rect, cell: f64) -> Buckets {
        let cell = if cell > 0.0 { cell } else { 32.0 };
        let cols = ((extent.w() / cell).ceil() as usize).clamp(1, 4096);
        let rows = ((extent.h() / cell).ceil() as usize).clamp(1, 4096);
        Buckets {
            ox: extent.x0,
            oy: extent.y0,
            cell,
            cols,
            rows,
        }
    }
    #[inline]
    fn range(&self, r: &Rect) -> (usize, usize, usize, usize) {
        // cell of coordinate v = floor(v), clamped; truncation equals floor for v >= 0
        let c0 = (r.x0 - self.ox) / self.cell;
        let c1 = (r.x1 - self.ox) / self.cell;
        let r0 = (r.y0 - self.oy) / self.cell;
        let r1 = (r.y1 - self.oy) / self.cell;
        let cl = |v: f64, n: usize| -> usize {
            if v.is_nan() || v < 0.0 {
                0
            } else if v >= n as f64 {
                n - 1
            } else {
                v as usize
            }
        };
        (
            cl(c0, self.cols),
            cl(c1, self.cols),
            cl(r0, self.rows),
            cl(r1, self.rows),
        )
    }
}

/// Static index over a fixed set of bounding boxes (compressed sparse rows).
#[derive(Debug)]
pub struct StaticIndex {
    b: Buckets,
    offsets: Vec<u32>,
    /// The boxes of every bucket, each with its first bucket (column, row): a query
    /// reports a box only in its first bucket within the query range, so results need no
    /// deduplication state (and the index can be shared between threads).
    entries: Vec<Entry>,
    boxes: Vec<Rect>,
}

/// A box in a bucket of a [`StaticIndex`], with the first bucket it lies in.
#[derive(Clone, Copy, Debug, Default)]
struct Entry {
    id: u32,
    col: u16,
    row: u16,
}

impl StaticIndex {
    pub fn new(boxes: Vec<Rect>, extent: &Rect, cell: f64) -> StaticIndex {
        let b = Buckets::new(extent, cell);
        let mut counts = vec![0u32; b.cols * b.rows + 1];
        for r in &boxes {
            if r.is_empty() {
                continue;
            }
            let (c0, c1, r0, r1) = b.range(r);
            for row in r0..=r1 {
                for col in c0..=c1 {
                    counts[row * b.cols + col + 1] += 1;
                }
            }
        }
        for i in 1..counts.len() {
            counts[i] += counts[i - 1];
        }
        let mut fill = counts.clone();
        let mut entries = vec![Entry::default(); *counts.last().unwrap_or(&0) as usize];
        for (id, r) in boxes.iter().enumerate() {
            if r.is_empty() {
                continue;
            }
            let (c0, c1, r0, r1) = b.range(r);
            // bucket coordinates fit u16 (at most 4096 columns and rows)
            let e = Entry {
                id: id as u32,
                col: c0 as u16,
                row: r0 as u16,
            };
            for row in r0..=r1 {
                for col in c0..=c1 {
                    let k = row * b.cols + col;
                    entries[fill[k] as usize] = e;
                    fill[k] += 1;
                }
            }
        }
        StaticIndex {
            b,
            offsets: counts,
            entries,
            boxes,
        }
    }

    pub fn len(&self) -> usize {
        self.boxes.len()
    }
    pub fn is_empty(&self) -> bool {
        self.boxes.is_empty()
    }

    /// Ids whose boxes touch `r` (closed), deduplicated, in bucket scan order
    /// (row-major, first occurrence) — deterministic for a given index.
    pub fn query(&self, r: &Rect, out: &mut Vec<u32>) {
        out.clear();
        if self.boxes.is_empty() {
            return;
        }
        let (c0, c1, r0, r1) = self.b.range(r);
        if c0 == c1 && r0 == r1 {
            let k = r0 * self.b.cols + c0;
            for e in &self.entries[self.offsets[k] as usize..self.offsets[k + 1] as usize] {
                if self.boxes[e.id as usize].touches(r) {
                    out.push(e.id);
                }
            }
            return;
        }
        // a box is met first (in scan order) in its first row and column of the range
        for row in r0..=r1 {
            let k0 = row * self.b.cols;
            let cells = &self.offsets[k0 + c0..=k0 + c1 + 1];
            for (col, w) in (c0..=c1).zip(cells.windows(2)) {
                for e in &self.entries[w[0] as usize..w[1] as usize] {
                    if (e.col as usize).max(c0) == col
                        && (e.row as usize).max(r0) == row
                        && self.boxes[e.id as usize].touches(r)
                    {
                        out.push(e.id);
                    }
                }
            }
        }
    }
}

impl StaticIndex {
    /// The ids of [`StaticIndex::query`] that are `open`, in the same order: an id that is
    /// not open costs no look at its box.
    pub fn query_open(&self, r: &Rect, open: &[bool], out: &mut Vec<u32>) {
        out.clear();
        if self.boxes.is_empty() {
            return;
        }
        let (c0, c1, r0, r1) = self.b.range(r);
        for row in r0..=r1 {
            let k0 = row * self.b.cols;
            let cells = &self.offsets[k0 + c0..=k0 + c1 + 1];
            for (col, w) in (c0..=c1).zip(cells.windows(2)) {
                for e in &self.entries[w[0] as usize..w[1] as usize] {
                    if open[e.id as usize]
                        && (e.col as usize).max(c0) == col
                        && (e.row as usize).max(r0) == row
                        && self.boxes[e.id as usize].touches(r)
                    {
                        out.push(e.id);
                    }
                }
            }
        }
    }
}

impl StaticIndex {
    /// The first id, in the order of [`StaticIndex::query`], whose box touches `r` and for
    /// which `f` holds (`f` is called in that order until it holds).
    pub fn find(&self, r: &Rect, mut f: impl FnMut(u32) -> bool) -> Option<u32> {
        if self.boxes.is_empty() {
            return None;
        }
        let (c0, c1, r0, r1) = self.b.range(r);
        if c0 == c1 && r0 == r1 {
            let k = r0 * self.b.cols + c0;
            return self.entries[self.offsets[k] as usize..self.offsets[k + 1] as usize]
                .iter()
                .map(|e| e.id)
                .find(|&id| self.boxes[id as usize].touches(r) && f(id));
        }
        for row in r0..=r1 {
            let k0 = row * self.b.cols;
            let cells = &self.offsets[k0 + c0..=k0 + c1 + 1];
            for (col, w) in (c0..=c1).zip(cells.windows(2)) {
                for e in &self.entries[w[0] as usize..w[1] as usize] {
                    if (e.col as usize).max(c0) == col
                        && (e.row as usize).max(r0) == row
                        && self.boxes[e.id as usize].touches(r)
                        && f(e.id)
                    {
                        return Some(e.id);
                    }
                }
            }
        }
        None
    }
}

impl StaticIndex {
    /// The ids of [`StaticIndex::query`] in the same order, one at a time: a caller that
    /// stops early does not pay for the rest.
    pub fn scan(&self, r: &Rect) -> Scan<'_> {
        let (c0, c1, r0, r1) = self.b.range(r);
        let k = r0 * self.b.cols + c0;
        Scan {
            ix: self,
            r: *r,
            c0,
            c1,
            r0,
            r1,
            col: c0,
            row: r0,
            pos: self.offsets[k] as usize,
            end: self.offsets[k + 1] as usize,
        }
    }
}

/// The lazy query of a [`StaticIndex`] ([`StaticIndex::scan`]).
pub struct Scan<'a> {
    ix: &'a StaticIndex,
    r: Rect,
    c0: usize,
    c1: usize,
    r0: usize,
    r1: usize,
    col: usize,
    row: usize,
    /// The entries of the current bucket still to visit.
    pos: usize,
    end: usize,
}

impl Iterator for Scan<'_> {
    type Item = u32;

    fn next(&mut self) -> Option<u32> {
        loop {
            for e in &self.ix.entries[self.pos..self.end] {
                self.pos += 1;
                // a box is met first (in scan order) in its first row and column of the range
                if (e.col as usize).max(self.c0) == self.col
                    && (e.row as usize).max(self.r0) == self.row
                    && self.ix.boxes[e.id as usize].touches(&self.r)
                {
                    return Some(e.id);
                }
            }
            if self.col < self.c1 {
                self.col += 1;
            } else if self.row < self.r1 {
                self.row += 1;
                self.col = self.c0;
            } else {
                return None;
            }
            let k = self.row * self.ix.b.cols + self.col;
            self.pos = self.ix.offsets[k] as usize;
            self.end = self.ix.offsets[k + 1] as usize;
        }
    }
}

/// Dynamic index (placed labels, leader segments). Removal is O(bucket size).
#[derive(Clone, Debug)]
pub struct DynIndex {
    b: Buckets,
    buckets: Vec<Vec<u32>>,
    boxes: Vec<Option<Rect>>,
    stamp: Vec<u32>,
    gen: u32,
}

impl DynIndex {
    pub fn new(extent: &Rect, cell: f64) -> DynIndex {
        let b = Buckets::new(extent, cell);
        DynIndex {
            b,
            buckets: vec![Vec::new(); b.cols * b.rows],
            boxes: Vec::new(),
            stamp: Vec::new(),
            gen: 0,
        }
    }

    /// Insert with an explicit id (ids are small integers chosen by the caller).
    pub fn insert(&mut self, id: u32, r: Rect) {
        if self.boxes.len() <= id as usize {
            self.boxes.resize(id as usize + 1, None);
        }
        if self.boxes[id as usize].is_some() {
            self.remove(id);
        }
        self.boxes[id as usize] = Some(r);
        let (c0, c1, r0, r1) = self.b.range(&r);
        for row in r0..=r1 {
            for col in c0..=c1 {
                self.buckets[row * self.b.cols + col].push(id);
            }
        }
    }

    pub fn remove(&mut self, id: u32) {
        let Some(Some(r)) = self.boxes.get(id as usize).copied() else {
            return;
        };
        let (c0, c1, r0, r1) = self.b.range(&r);
        for row in r0..=r1 {
            for col in c0..=c1 {
                let v = &mut self.buckets[row * self.b.cols + col];
                if let Some(p) = v.iter().position(|&x| x == id) {
                    v.swap_remove(p);
                }
            }
        }
        self.boxes[id as usize] = None;
    }

    pub fn get(&self, id: u32) -> Option<&Rect> {
        self.boxes.get(id as usize).and_then(|b| b.as_ref())
    }

    /// Whether `f` holds for the id and the box of some entry whose box touches `r` (`f` may
    /// see an entry more than once).
    pub fn any(&self, r: &Rect, mut f: impl FnMut(u32, &Rect) -> bool) -> bool {
        let (c0, c1, r0, r1) = self.b.range(r);
        (r0..=r1).any(|row| {
            let k = row * self.b.cols;
            (self.buckets[k + c0..=k + c1].iter().flatten())
                .any(|&id| matches!(&self.boxes[id as usize], Some(b) if b.touches(r) && f(id, b)))
        })
    }

    /// Ids whose boxes touch `r`, deduplicated, in bucket scan order (deterministic for a
    /// given history of inserts and removals; removal swaps the last bucket entry in).
    pub fn query(&mut self, r: &Rect, out: &mut Vec<u32>) {
        out.clear();
        let (c0, c1, r0, r1) = self.b.range(r);
        if self.stamp.len() < self.boxes.len() {
            self.stamp.resize(self.boxes.len(), 0);
        }
        self.gen = self.gen.wrapping_add(1);
        if self.gen == 0 {
            self.stamp.iter_mut().for_each(|x| *x = 0);
            self.gen = 1;
        }
        for row in r0..=r1 {
            for col in c0..=c1 {
                for &id in &self.buckets[row * self.b.cols + col] {
                    let slot = &mut self.stamp[id as usize];
                    if *slot == self.gen {
                        continue;
                    }
                    *slot = self.gen;
                    if let Some(Some(b)) = self.boxes.get(id as usize) {
                        if b.touches(r) {
                            out.push(id);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_query() {
        let boxes = vec![
            Rect::xywh(0.0, 0.0, 10.0, 10.0),
            Rect::xywh(50.0, 50.0, 5.0, 5.0),
            Rect::xywh(5.0, 5.0, 100.0, 2.0),
        ];
        let ix = StaticIndex::new(boxes, &Rect::xywh(0.0, 0.0, 200.0, 200.0), 16.0);
        let mut out = Vec::new();
        ix.query(&Rect::xywh(8.0, 8.0, 1.0, 1.0), &mut out);
        assert_eq!(out, vec![0]);
        ix.query(&Rect::xywh(0.0, 0.0, 60.0, 60.0), &mut out);
        out.sort_unstable();
        assert_eq!(out, vec![0, 1, 2]);
    }

    #[test]
    fn scan_yields_the_query() {
        // boxes over several buckets, on bucket borders and beyond the extent
        let mut boxes = Vec::new();
        for k in 0..60u32 {
            let (x, y) = (
                f64::from(k * 37 % 230) - 10.0,
                f64::from(k * 53 % 220) - 5.0,
            );
            boxes.push(Rect::xywh(
                x,
                y,
                f64::from(k % 7) * 9.0,
                f64::from(k % 5) * 8.0,
            ));
        }
        boxes.push(Rect::EMPTY);
        let ix = StaticIndex::new(boxes, &Rect::xywh(0.0, 0.0, 200.0, 200.0), 16.0);
        let mut out = Vec::new();
        for k in 0..80u32 {
            let (x, y) = (
                f64::from(k * 29 % 240) - 20.0,
                f64::from(k * 41 % 240) - 20.0,
            );
            let r = Rect::xywh(x, y, f64::from(k % 9) * 11.0, f64::from(k % 4) * 17.0);
            ix.query(&r, &mut out);
            assert_eq!(ix.scan(&r).collect::<Vec<_>>(), out);
            // and the open ones of them, for any choice of those
            for step in [1, 2, 3, 7] {
                let open: Vec<bool> = (0..ix.len()).map(|id| id % step == 0).collect();
                let mut some = Vec::new();
                ix.query_open(&r, &open, &mut some);
                out.retain(|&id| open[id as usize]);
                assert_eq!(some, out);
                ix.query(&r, &mut out);
            }
        }
        let empty = StaticIndex::new(vec![], &Rect::xywh(0.0, 0.0, 200.0, 200.0), 16.0);
        assert_eq!(empty.scan(&Rect::xywh(0.0, 0.0, 50.0, 50.0)).count(), 0);
        empty.query_open(&Rect::xywh(0.0, 0.0, 50.0, 50.0), &[], &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn dynamic_insert_remove() {
        let mut ix = DynIndex::new(&Rect::xywh(0.0, 0.0, 100.0, 100.0), 10.0);
        ix.insert(3, Rect::xywh(0.0, 0.0, 30.0, 30.0));
        ix.insert(1, Rect::xywh(20.0, 20.0, 5.0, 5.0));
        let mut out = Vec::new();
        ix.query(&Rect::xywh(21.0, 21.0, 1.0, 1.0), &mut out);
        out.sort_unstable();
        assert_eq!(out, vec![1, 3]);
        ix.remove(3);
        ix.query(&Rect::xywh(21.0, 21.0, 1.0, 1.0), &mut out);
        assert_eq!(out, vec![1]);
    }
}
