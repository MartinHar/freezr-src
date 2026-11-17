//! Scrolling capture stitcher. Pure: works on RGBA buffers, no OS calls.
//!
//! Each step is a capture of the same screen region after the user scrolled.
//! [`find_overlap`] finds how far the content moved between two frames and
//! how many rows at the top / bottom stayed fixed (sticky header / footer).
//! [`Stitcher`] keeps the stitched image and appends only the new rows.
//!
//! Rows are compared through signatures: every row is split into vertical
//! strips and each strip is hashed. Two rows count as equal when at most a
//! few strips differ, so an overlay scrollbar or a blinking caret does not
//! break the match.

#![cfg_attr(not(test), allow(dead_code))] // Used by the scroll mode (task 07.6).

use std::fmt;

/// Strips per row.
const STRIPS: usize = 32;
/// Strips that may differ in two rows that still count as equal.
const STRIP_TOLERANCE: usize = 2;
/// A fixed header or footer is at most this part of the frame height.
const MAX_FIXED_DIVISOR: usize = 3;
/// Rows with content (not a single colour) that must match to accept an overlap.
const MIN_MATCH_ROWS: usize = 8;
/// Part of the overlap that may differ: a caret, an animation, or a block that
/// changed its hover look because a different item is now under the pointer.
const MAX_MISMATCH_RATIO: f64 = 0.35;
/// Of the content rows in the overlap, at least this part must match.
const MIN_CONTENT_MATCH_RATIO: f64 = 0.5;
/// Score weight of one mismatching row against one matching content row.
const MISMATCH_PENALTY: i64 = 2;

/// Borrowed, tightly packed RGBA image (`width * height * 4` bytes).
#[derive(Debug, Clone, Copy)]
pub struct ImageRef<'a> {
    pub width: u32,
    pub height: u32,
    pub rgba: &'a [u8],
}

impl<'a> ImageRef<'a> {
    pub fn new(width: u32, height: u32, rgba: &'a [u8]) -> Result<Self, StitchError> {
        if width == 0 || height == 0 || rgba.len() != width as usize * height as usize * 4 {
            return Err(StitchError::BadImage);
        }
        Ok(Self {
            width,
            height,
            rgba,
        })
    }

    fn row_bytes(&self) -> usize {
        self.width as usize * 4
    }
}

/// Why a step could not be added. `Display` gives the message for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StitchError {
    /// Frames are identical: the user did not scroll.
    NotScrolled,
    /// No common rows: scrolled too far.
    NoOverlap,
    /// Content moved down: the user scrolled up.
    ScrolledUp,
    /// The result would be taller than the limit.
    TooTall { max_rows: u32 },
    /// Frame size differs from the first frame (region or display changed).
    SizeMismatch,
    /// Buffer length does not match the size.
    BadImage,
}

impl fmt::Display for StitchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotScrolled => {
                write!(
                    f,
                    "Nothing changed. Scroll down a little, then press Space."
                )
            }
            Self::NoOverlap => write!(
                f,
                "No overlap found. Scroll back a little and press Space again."
            ),
            Self::ScrolledUp => write!(
                f,
                "The content moved down. Scroll down, not up, then press Space."
            ),
            Self::TooTall { max_rows } => write!(
                f,
                "Maximum height reached ({max_rows} pixels). Press Enter to finish."
            ),
            Self::SizeMismatch => write!(f, "The capture size changed. Press Esc and start again."),
            Self::BadImage => write!(
                f,
                "The capture could not be read. Press Space to try again."
            ),
        }
    }
}

impl std::error::Error for StitchError {}

/// How two consecutive frames line up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Overlap {
    /// Rows the content moved up (scroll distance in device pixels).
    pub offset: u32,
    /// Fixed rows at the top (same in both frames).
    pub header: u32,
    /// Fixed rows at the bottom (same in both frames).
    pub footer: u32,
}

/// Per-row strip hashes of one frame.
#[derive(Debug, Clone)]
pub struct RowSigs {
    strips: usize,
    tolerance: usize,
    hashes: Vec<u64>,
    /// Row has more than one colour (gives evidence for a match).
    content: Vec<bool>,
}

impl RowSigs {
    pub fn of(img: ImageRef<'_>) -> Self {
        let width = img.width as usize;
        let strips = STRIPS.min(width);
        let tolerance = STRIP_TOLERANCE.min(strips / 8);
        let rows = img.height as usize;
        let mut hashes = Vec::with_capacity(rows * strips);
        let mut content = Vec::with_capacity(rows);
        for row in img.rgba.chunks_exact(img.row_bytes()) {
            let (pixels, _) = row.as_chunks::<4>();
            content.push(pixels.iter().any(|px| *px != pixels[0]));
            for s in 0..strips {
                let start = s * width / strips * 4;
                let end = (s + 1) * width / strips * 4;
                hashes.push(hash(&row[start..end]));
            }
        }
        Self {
            strips,
            tolerance,
            hashes,
            content,
        }
    }

    fn rows(&self) -> usize {
        self.content.len()
    }

    fn row(&self, y: usize) -> &[u64] {
        &self.hashes[y * self.strips..(y + 1) * self.strips]
    }

    /// Row `ya` of `self` equals row `yb` of `other`, allowing a few strips to differ.
    fn row_eq(&self, ya: usize, other: &Self, yb: usize) -> bool {
        let mut diffs = 0;
        for (a, b) in self.row(ya).iter().zip(other.row(yb)) {
            if a != b {
                diffs += 1;
                if diffs > self.tolerance {
                    return false;
                }
            }
        }
        true
    }
}

fn hash(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let (pixels, _) = bytes.as_chunks::<4>();
    for px in pixels {
        let v = u32::from_le_bytes(*px);
        h = (h.rotate_left(5) ^ u64::from(v)).wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Find how the content moved from `prev` to `next` (both the same size).
pub fn find_overlap(prev: &RowSigs, next: &RowSigs) -> Result<Overlap, StitchError> {
    if prev.rows() != next.rows() || prev.strips != next.strips {
        return Err(StitchError::SizeMismatch);
    }
    let h = prev.rows();
    let same: Vec<bool> = (0..h).map(|y| prev.row_eq(y, next, y)).collect();
    if same.iter().all(|&s| s) {
        return Err(StitchError::NotScrolled);
    }

    let cap = h / MAX_FIXED_DIVISOR;
    let header = same.iter().take_while(|&&s| s).count().min(cap);
    let footer = same.iter().rev().take_while(|&&s| s).count().min(cap);
    let band_end = h - footer;
    let band = band_end - header;
    if band < MIN_MATCH_ROWS {
        return Err(StitchError::NoOverlap);
    }
    let reach = (band - MIN_MATCH_ROWS) as isize;

    // (score, offset)
    let mut best: Option<(i64, isize)> = None;
    for d in -reach..=reach {
        // Row y of `next` shows what row y + d of `prev` showed.
        let start = (header as isize).max(header as isize - d) as usize;
        let end = (band_end as isize).min(band_end as isize - d) as usize;
        let overlap = end - start;
        let allowed = (overlap as f64 * MAX_MISMATCH_RATIO) as usize;
        let mut matches = 0usize;
        let mut mismatches = 0usize;
        let mut content = 0usize;
        for y in start..end {
            let ya = (y as isize + d) as usize;
            let is_content = next.content[y] || prev.content[ya];
            content += usize::from(is_content);
            if prev.row_eq(ya, next, y) {
                matches += usize::from(is_content);
            } else {
                mismatches += 1;
                if mismatches > allowed {
                    break;
                }
            }
        }
        if mismatches > allowed
            || matches < MIN_MATCH_ROWS
            || (matches as f64) < content as f64 * MIN_CONTENT_MATCH_RATIO
        {
            continue;
        }
        let score = matches as i64 - MISMATCH_PENALTY * mismatches as i64;
        if best.is_none_or(|(s, _)| score > s) {
            best = Some((score, d));
        }
    }

    match best {
        None => Err(StitchError::NoOverlap),
        Some((_, 0)) => Err(StitchError::NotScrolled),
        Some((_, d)) if d < 0 => Err(StitchError::ScrolledUp),
        Some((_, d)) => Ok(Overlap {
            offset: d as u32,
            header: header as u32,
            footer: footer as u32,
        }),
    }
}

/// Why two frames did not line up, for debugging: the best offsets found
/// with their matching and differing rows, valid or not.
pub fn explain(prev: &RowSigs, next: &RowSigs) -> String {
    if prev.rows() != next.rows() || prev.strips != next.strips {
        return "size mismatch".into();
    }
    let h = prev.rows();
    let same = (0..h).filter(|&y| prev.row_eq(y, next, y)).count();
    let mut rows: Vec<(i64, isize, usize, usize, usize)> = Vec::new();
    let reach = h as isize - 1;
    for d in -reach..=reach {
        let start = 0isize.max(-d) as usize;
        let end = (h as isize).min(h as isize - d) as usize;
        let (mut m, mut x, mut c) = (0, 0, 0);
        for y in start..end {
            let ya = (y as isize + d) as usize;
            let is_content = next.content[y] || prev.content[ya];
            c += usize::from(is_content);
            if prev.row_eq(ya, next, y) {
                m += usize::from(is_content);
            } else {
                x += 1;
            }
        }
        rows.push((m as i64 - x as i64, d, m, x, c));
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r.0));
    let mut out = format!("rows {h}, equal at the same position {same}\n");
    for (_, d, m, x, c) in rows.iter().take(5) {
        out.push_str(&format!(
            "offset {d}: matching content rows {m} of {c}, differing rows {x}\n"
        ));
    }
    out
}

/// Result of a successful step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StepInfo {
    pub overlap: Overlap,
    /// Height of the stitched image after this step.
    pub total_rows: u32,
    /// Frames in the result, including the first one.
    pub steps: usize,
}

struct Undo {
    rows_before: usize,
    removed_tail: Vec<u8>,
    sigs_before: RowSigs,
}

/// The stitched image, built one frame at a time.
///
/// The image always ends with the bottom of the last frame. A step drops the
/// fixed footer rows from the end, then appends the newly scrolled rows and
/// the footer of the new frame, so the footer appears once, at the bottom,
/// and the header once, at the top.
pub struct Stitcher {
    width: u32,
    height: u32,
    max_rows: u32,
    canvas: Vec<u8>,
    rows: usize,
    last: RowSigs,
    undo: Vec<Undo>,
}

impl Stitcher {
    /// Start with the first frame. `max_rows` caps the result height
    /// (raised to the frame height if smaller).
    pub fn new(first: ImageRef<'_>, max_rows: u32) -> Self {
        Self {
            width: first.width,
            height: first.height,
            max_rows: max_rows.max(first.height),
            canvas: first.rgba.to_vec(),
            rows: first.height as usize,
            last: RowSigs::of(first),
            undo: Vec::new(),
        }
    }

    /// Add the next frame. On error nothing changes.
    pub fn push(&mut self, frame: ImageRef<'_>) -> Result<StepInfo, StitchError> {
        if frame.width != self.width || frame.height != self.height {
            return Err(StitchError::SizeMismatch);
        }
        let sigs = RowSigs::of(frame);
        let overlap = find_overlap(&self.last, &sigs)?;
        let footer = overlap.footer as usize;
        let offset = overlap.offset as usize;
        let new_rows = self.rows + offset;
        if new_rows > self.max_rows as usize {
            return Err(StitchError::TooTall {
                max_rows: self.max_rows,
            });
        }

        let rb = frame.row_bytes();
        let keep = (self.rows - footer) * rb;
        let removed_tail = self.canvas.split_off(keep);
        let from = (self.height as usize - footer - offset) * rb;
        self.canvas.extend_from_slice(&frame.rgba[from..]);
        self.undo.push(Undo {
            rows_before: self.rows,
            removed_tail,
            sigs_before: std::mem::replace(&mut self.last, sigs),
        });
        self.rows = new_rows;
        Ok(StepInfo {
            overlap,
            total_rows: self.rows as u32,
            steps: self.steps(),
        })
    }

    /// [`explain`] for `frame` against the last frame (debugging failures).
    pub fn explain(&self, frame: ImageRef<'_>) -> String {
        explain(&self.last, &RowSigs::of(frame))
    }

    /// Remove the last added step. False when only the first frame is left.
    pub fn undo(&mut self) -> bool {
        let Some(u) = self.undo.pop() else {
            return false;
        };
        let rb = self.width as usize * 4;
        let keep = u.rows_before * rb - u.removed_tail.len();
        self.canvas.truncate(keep);
        self.canvas.extend_from_slice(&u.removed_tail);
        self.rows = u.rows_before;
        self.last = u.sigs_before;
        true
    }

    /// Frames in the result, including the first one.
    pub fn steps(&self) -> usize {
        self.undo.len() + 1
    }

    pub fn rows(&self) -> u32 {
        self.rows as u32
    }

    pub fn image(&self) -> ImageRef<'_> {
        ImageRef {
            width: self.width,
            height: self.rows as u32,
            rgba: &self.canvas,
        }
    }

    /// Take the stitched RGBA buffer (`width * rows * 4` bytes).
    pub fn into_rgba(self) -> Vec<u8> {
        self.canvas
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: u32 = 200;

    /// Deterministic pseudo-random numbers (xorshift).
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
    }

    /// A tall "document": text-like lines with blank gaps and some long
    /// blank sections, so uniform rows are common as on real pages.
    fn document(rows: u32, seed: u64) -> Vec<u8> {
        let mut rng = Rng(seed);
        let mut out = Vec::with_capacity((W * rows * 4) as usize);
        for y in 0..rows {
            let in_gap = (y % 24) >= 16 || (y % 600) >= 520;
            for _ in 0..W {
                if in_gap {
                    out.extend_from_slice(&[255, 255, 255, 255]);
                } else {
                    let v = rng.next();
                    let ink = v.is_multiple_of(3);
                    let c = if ink { (v >> 8) as u8 & 0x7f } else { 255 };
                    out.extend_from_slice(&[c, c, c, 255]);
                }
            }
        }
        out
    }

    fn rows_of(img: &[u8], from: u32, count: u32) -> Vec<u8> {
        let rb = (W * 4) as usize;
        img[from as usize * rb..(from + count) as usize * rb].to_vec()
    }

    fn solid(rows: u32, seed: u8) -> Vec<u8> {
        let mut v = Vec::new();
        for y in 0..rows {
            for x in 0..W {
                v.extend_from_slice(&[seed, (x % 7) as u8 * 30, (y % 5) as u8 * 50, 255]);
            }
        }
        v
    }

    fn img(rgba: &[u8]) -> ImageRef<'_> {
        ImageRef::new(W, rgba.len() as u32 / (W * 4), rgba).unwrap()
    }

    #[test]
    fn rebuilds_a_tall_image_from_overlapping_windows() {
        let doc = document(3000, 7);
        let h = 400;
        let offsets = [0, 150, 330, 600, 900, 1250, 1500, 1850, 2200, 2550];
        let mut st = Stitcher::new(img(&rows_of(&doc, 0, h)), 30_000);
        let mut prev = 0;
        for &off in &offsets[1..] {
            let info = st
                .push(img(&rows_of(&doc, off, h)))
                .unwrap_or_else(|e| panic!("{off}: {e:?}"));
            assert_eq!(info.overlap.offset, off - prev, "step to {off}");
            prev = off;
        }
        assert_eq!(st.steps(), offsets.len());
        assert_eq!(st.rows(), 2550 + h);
        assert!(st.into_rgba() == rows_of(&doc, 0, 2550 + h));
    }

    #[test]
    fn fixed_header_and_footer_appear_once() {
        let doc = document(2000, 11);
        let (head, foot, view) = (40, 30, 330);
        let header = solid(head, 10);
        let footer = solid(foot, 200);
        let frame = |off: u32| {
            let mut f = header.clone();
            f.extend(rows_of(&doc, off, view));
            f.extend_from_slice(&footer);
            f
        };
        let mut st = Stitcher::new(img(&frame(0)), 30_000);
        for off in [120, 260, 500, 700] {
            let info = st.push(img(&frame(off))).unwrap();
            // Blank rows next to a fixed bar may count as fixed too; the
            // output is the same either way.
            assert!(info.overlap.header >= head);
            assert!(info.overlap.footer >= foot);
        }
        let mut expected = header.clone();
        expected.extend(rows_of(&doc, 0, 700 + view));
        expected.extend_from_slice(&footer);
        assert_eq!(st.rows(), head + 700 + view + foot);
        assert!(st.into_rgba() == expected);
    }

    #[test]
    fn no_overlap_is_reported_and_nothing_changes() {
        let doc = document(2000, 3);
        let mut st = Stitcher::new(img(&rows_of(&doc, 0, 300)), 30_000);
        let err = st.push(img(&rows_of(&doc, 900, 300))).unwrap_err();
        assert_eq!(err, StitchError::NoOverlap);
        assert_eq!(st.steps(), 1);
        assert_eq!(st.rows(), 300);
        // Recovers after scrolling back.
        let info = st.push(img(&rows_of(&doc, 200, 300))).unwrap();
        assert_eq!(info.overlap.offset, 200);
    }

    #[test]
    fn identical_frames_mean_not_scrolled() {
        let doc = document(600, 5);
        let f = rows_of(&doc, 0, 300);
        let mut st = Stitcher::new(img(&f), 30_000);
        assert_eq!(st.push(img(&f)).unwrap_err(), StitchError::NotScrolled);
        // Blank frames too.
        let blank = vec![255; (W * 100 * 4) as usize];
        let mut st = Stitcher::new(img(&blank), 30_000);
        assert_eq!(st.push(img(&blank)).unwrap_err(), StitchError::NotScrolled);
    }

    #[test]
    fn a_blinking_caret_is_still_not_scrolled() {
        let doc = document(600, 5);
        let f = rows_of(&doc, 0, 300);
        let mut g = f.clone();
        // 2-pixel wide caret, 12 rows high.
        for y in 100..112 {
            let i = ((y * W + 50) * 4) as usize;
            g[i..i + 8].copy_from_slice(&[0, 0, 0, 255, 0, 0, 0, 255]);
        }
        let mut st = Stitcher::new(img(&f), 30_000);
        assert_eq!(st.push(img(&g)).unwrap_err(), StitchError::NotScrolled);
    }

    #[test]
    fn small_overlap_still_stitches() {
        let doc = document(1000, 9);
        // Rows 0..16 of each line are text: start the second frame on text.
        let mut st = Stitcher::new(img(&rows_of(&doc, 0, 300)), 30_000);
        let info = st.push(img(&rows_of(&doc, 288, 300))).unwrap();
        assert_eq!(info.overlap.offset, 288);
        assert!(st.into_rgba() == rows_of(&doc, 0, 588));
    }

    #[test]
    fn scrolling_up_is_reported() {
        let doc = document(1000, 13);
        let mut st = Stitcher::new(img(&rows_of(&doc, 300, 300)), 30_000);
        assert_eq!(
            st.push(img(&rows_of(&doc, 200, 300))).unwrap_err(),
            StitchError::ScrolledUp
        );
    }

    #[test]
    fn a_moving_scrollbar_does_not_break_the_match() {
        let doc = document(2000, 17);
        let h = 300;
        let frame = |off: u32| {
            let mut f = rows_of(&doc, off, h);
            // 10 px scrollbar on the right with a thumb that moves.
            for y in 0..h {
                let thumb = y >= off / 8 && y < off / 8 + 60;
                for x in W - 10..W {
                    let i = ((y * W + x) * 4) as usize;
                    let c = if thumb { 90 } else { 230 };
                    f[i..i + 4].copy_from_slice(&[c, c, c, 255]);
                }
            }
            f
        };
        let mut st = Stitcher::new(img(&frame(0)), 30_000);
        for (prev, off) in [(0, 180), (180, 400), (400, 650)] {
            let info = st.push(img(&frame(off))).unwrap();
            assert_eq!(info.overlap.offset, off - prev);
        }
        assert_eq!(st.rows(), 650 + h);
        // Everything left of the scrollbar matches the document.
        let out = st.into_rgba();
        let rb = (W * 4) as usize;
        let content = ((W - 10) * 4) as usize;
        for y in 0..(650 + h) as usize {
            assert_eq!(
                out[y * rb..y * rb + content],
                doc[y * rb..y * rb + content],
                "row {y}"
            );
        }
    }

    #[test]
    fn a_block_that_changes_its_hover_look_does_not_break_the_match() {
        let doc = document(2000, 29);
        let h = 400;
        // Tint rows [from, from + 40) of a frame (hover background).
        let frame = |off: u32, hovered: u32| {
            let mut f = rows_of(&doc, off, h);
            for y in hovered..hovered + 40 {
                for x in 0..W {
                    let i = ((y * W + x) * 4) as usize;
                    f[i + 2] = f[i + 2].wrapping_sub(12);
                }
            }
            f
        };
        // The pointer stays still; a different item is under it after scrolling.
        let mut st = Stitcher::new(img(&frame(0, 200)), 30_000);
        let info = st.push(img(&frame(150, 200))).unwrap();
        assert_eq!(info.overlap.offset, 150);
        let info = st.push(img(&frame(360, 200))).unwrap();
        assert_eq!(info.overlap.offset, 210);
        assert_eq!(st.rows(), 360 + h);
    }

    #[test]
    fn explain_lists_the_best_offsets() {
        let doc = document(1000, 31);
        let a = RowSigs::of(img(&rows_of(&doc, 0, 300)));
        let b = RowSigs::of(img(&rows_of(&doc, 120, 300)));
        let text = explain(&a, &b);
        assert!(text.contains("offset 120:"), "{text}");
    }

    #[test]
    fn undo_restores_the_previous_state() {
        let doc = document(2000, 21);
        let (head, foot, view) = (20, 20, 260);
        let header = solid(head, 1);
        let footer = solid(foot, 2);
        let frame = |off: u32| {
            let mut f = header.clone();
            f.extend(rows_of(&doc, off, view));
            f.extend_from_slice(&footer);
            f
        };
        let mut st = Stitcher::new(img(&frame(0)), 30_000);
        st.push(img(&frame(150))).unwrap();
        let after_one = st.image().rgba.to_vec();
        st.push(img(&frame(320))).unwrap();
        assert!(st.undo());
        assert_eq!(st.steps(), 2);
        assert!(st.image().rgba == after_one.as_slice());
        // Matching continues from the restored frame.
        let info = st.push(img(&frame(300))).unwrap();
        assert_eq!(info.overlap.offset, 150);
        assert!(st.undo());
        assert!(st.undo());
        assert!(!st.undo());
        assert!(st.image().rgba == frame(0).as_slice());
    }

    #[test]
    fn height_is_capped() {
        let doc = document(2000, 23);
        let mut st = Stitcher::new(img(&rows_of(&doc, 0, 300)), 500);
        st.push(img(&rows_of(&doc, 150, 300))).unwrap();
        let err = st.push(img(&rows_of(&doc, 250, 300))).unwrap_err();
        assert_eq!(err, StitchError::TooTall { max_rows: 500 });
        assert_eq!(st.rows(), 450);
    }

    #[test]
    fn size_changes_and_bad_buffers_are_rejected() {
        let doc = document(600, 1);
        let mut st = Stitcher::new(img(&rows_of(&doc, 0, 300)), 30_000);
        assert_eq!(
            st.push(img(&rows_of(&doc, 50, 299))).unwrap_err(),
            StitchError::SizeMismatch
        );
        assert_eq!(
            ImageRef::new(W, 10, &[0; 12]).unwrap_err(),
            StitchError::BadImage
        );
    }

    #[test]
    fn messages_are_human() {
        assert_eq!(
            StitchError::NoOverlap.to_string(),
            "No overlap found. Scroll back a little and press Space again."
        );
    }
}
