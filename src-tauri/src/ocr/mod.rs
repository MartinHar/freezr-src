//! Text recognition (SPEC F12): the text inside an image, as plain text.
//!
//! The OS engine does the work, on the device: macOS Vision
//! (`VNRecognizeTextRequest`), Windows `Windows.Media.Ocr`. Each engine sits
//! behind [`Engine`]. The shared part here is unit-tested: tall images are cut
//! into tiles at blank rows (engines read small text badly when a long
//! scrolling capture is scaled down), and the recognised lines are put back
//! into reading order.

use std::fmt;

use serde::Serialize;

use crate::output::RgbaImage;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

/// One recognised line, with its box in pixels of the image it came from.
#[derive(Debug, Clone, PartialEq)]
pub struct TextLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// The line's words with their own boxes (empty: the engine gave none,
    /// the whole line counts as one word).
    pub words: Vec<Word>,
}

/// One word and its box, for selecting text on the frozen screen.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Word {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Word {
    fn shift(&mut self, dy: f64, factor: f64) {
        self.y += dy;
        self.x *= factor;
        self.y *= factor;
        self.width *= factor;
        self.height *= factor;
    }
}

/// Split `text` at whitespace: each word with its UTF-16 range `(start, len)`
/// (what macOS asks for to measure a word's box).
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
pub fn utf16_words(text: &str) -> Vec<(&str, usize, usize)> {
    let mut out = Vec::new();
    let mut pos = 0;
    let mut start: Option<(usize, usize)> = None; // (byte, utf16)
    for (i, c) in text.char_indices() {
        if c.is_whitespace() {
            if let Some((b, u)) = start.take() {
                out.push((&text[b..i], u, pos - u));
            }
        } else if start.is_none() {
            start = Some((i, pos));
        }
        pos += c.len_utf16();
    }
    if let Some((b, u)) = start {
        out.push((&text[b..], u, pos - u));
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OcrError {
    /// The engine ran but found nothing.
    NoText,
    /// No engine on this system (Windows without an OCR language, Linux).
    Unavailable(String),
    Failed(String),
}

impl fmt::Display for OcrError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoText => write!(
                f,
                "No text found here. Select an area with text, or use Copy for the image."
            ),
            Self::Unavailable(detail) => write!(
                f,
                "Text recognition is not available on this computer ({detail})."
            ),
            Self::Failed(detail) => write!(
                f,
                "Freezr could not read the text. Try again, or select a smaller area. ({detail})"
            ),
        }
    }
}

impl std::error::Error for OcrError {}

/// A platform OCR engine.
pub trait Engine: Sync {
    /// Largest image (width, height) the engine reads well in one go.
    fn max_size(&self) -> (u32, u32);
    /// Whether several images may be read at the same time on different
    /// threads (the second pass's tiles are then read in parallel).
    fn parallel(&self) -> bool {
        false
    }
    /// Lines found in `image` (no larger than [`Engine::max_size`]).
    fn recognize(&self, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError>;
}

/// The text in `image`, in reading order, using this system's engine.
pub fn recognize_text(image: &RgbaImage) -> Result<String, OcrError> {
    #[cfg(target_os = "macos")]
    let engine = macos::Vision;
    #[cfg(target_os = "windows")]
    let engine = windows::WindowsOcr::new()?;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return Err(OcrError::Unavailable("unsupported system".into()));
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    recognize_with(&engine, image)
}

/// The words in `image` by row, in reading order, using this system's engine.
/// No text is an empty list, not an error.
pub fn recognize_words(image: &RgbaImage) -> Result<Vec<Vec<Word>>, OcrError> {
    #[cfg(target_os = "macos")]
    let engine = macos::Vision;
    #[cfg(target_os = "windows")]
    let engine = windows::WindowsOcr::new()?;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return Err(OcrError::Unavailable("unsupported system".into()));
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    Ok(rows(lines_with(&engine, image)?))
}

/// [`recognize_text`] with a given engine.
pub fn recognize_with(engine: &dyn Engine, image: &RgbaImage) -> Result<String, OcrError> {
    let text = layout(lines_with(engine, image)?);
    if text.is_empty() {
        Err(OcrError::NoText)
    } else {
        Ok(text)
    }
}

/// Read the whole image, then (when it is large) read it again in smaller
/// overlapping tiles and add the lines the first pass missed: engines shrink a
/// large image and then drop small text. Boxes in `image` pixels.
pub(crate) fn lines_with(
    engine: &dyn Engine,
    image: &RgbaImage,
) -> Result<Vec<TextLine>, OcrError> {
    if image.width <= DETAIL_TILE && image.height <= DETAIL_TILE {
        return whole_pass(engine, image);
    }
    // Tiles that are one flat colour hold no text: not read.
    let tiles: Vec<(u32, u32, RgbaImage)> = detail_tiles(image.width, image.height)
        .into_iter()
        .map(|(x, y, w, h)| (x, y, crop_rect(image, x, y, w, h)))
        .filter(|(_, _, tile)| !is_flat(tile))
        .collect();
    let read_tile = |(x, y, tile): &(u32, u32, RgbaImage)| {
        engine.recognize(tile).map(|lines| moved(lines, *x, *y))
    };
    let (mut lines, extra) = if engine.parallel() {
        // The whole image and every tile at the same time.
        std::thread::scope(|scope| {
            let whole = scope.spawn(|| whole_pass(engine, image));
            let jobs: Vec<_> = tiles
                .iter()
                .map(|t| scope.spawn(move || read_tile(t)))
                .collect();
            let mut extra = Vec::new();
            for job in jobs {
                extra.extend(join(job)??);
            }
            Ok::<_, OcrError>((join(whole)??, extra))
        })?
    } else {
        let lines = whole_pass(engine, image)?;
        let mut extra = Vec::new();
        for t in &tiles {
            extra.extend(read_tile(t)?);
        }
        (lines, extra)
    };
    merge_missed(&mut lines, extra);
    Ok(lines)
}

fn join<T>(handle: std::thread::ScopedJoinHandle<'_, T>) -> Result<T, OcrError> {
    handle
        .join()
        .map_err(|_| OcrError::Failed("text recognition stopped unexpectedly".into()))
}

/// Lines read in a tile at `(x, y)`, moved onto the whole image.
fn moved(mut lines: Vec<TextLine>, x: u32, y: u32) -> Vec<TextLine> {
    let (dx, dy) = (f64::from(x), f64::from(y));
    for line in &mut lines {
        line.x += dx;
        line.y += dy;
        for word in &mut line.words {
            word.x += dx;
            word.y += dy;
        }
    }
    lines
}

/// Every pixel about the same colour (sampled): no text to read.
fn is_flat(image: &RgbaImage) -> bool {
    let first = &image.data[..4];
    image
        .data
        .as_chunks::<4>()
        .0
        .iter()
        .step_by(7)
        .all(|p| p.iter().zip(first).all(|(a, b)| a.abs_diff(*b) <= 12))
}

/// Side of the tiles of the second pass, and how much neighbours overlap (so
/// a line or word cut at one tile's edge is whole in the next).
const DETAIL_TILE: u32 = 1600;
const DETAIL_OVERLAP: u32 = 400;

/// Tiles `(x, y, width, height)` of at most [`DETAIL_TILE`] that cover the
/// image, overlapping by [`DETAIL_OVERLAP`].
pub fn detail_tiles(width: u32, height: u32) -> Vec<(u32, u32, u32, u32)> {
    fn starts(len: u32) -> Vec<u32> {
        if len <= DETAIL_TILE {
            return vec![0];
        }
        let step = DETAIL_TILE - DETAIL_OVERLAP;
        let mut out: Vec<u32> = (0..)
            .map(|i| i * step)
            .take_while(|&s| s + DETAIL_TILE < len)
            .collect();
        out.push(len - DETAIL_TILE);
        out
    }
    let mut tiles = Vec::new();
    for &y in &starts(height) {
        for &x in &starts(width) {
            tiles.push((x, y, DETAIL_TILE.min(width), DETAIL_TILE.min(height)));
        }
    }
    tiles
}

fn crop_rect(image: &RgbaImage, x: u32, y: u32, w: u32, h: u32) -> RgbaImage {
    let stride = image.width as usize * 4;
    let mut data = Vec::with_capacity(w as usize * h as usize * 4);
    for row in y..y + h {
        let start = row as usize * stride + x as usize * 4;
        data.extend_from_slice(&image.data[start..start + w as usize * 4]);
    }
    RgbaImage {
        width: w,
        height: h,
        data,
    }
}

/// Add the lines of `extra` that no line already covers. Longer lines first,
/// so a line cut by a tile edge loses to the same line read whole.
fn merge_missed(lines: &mut Vec<TextLine>, mut extra: Vec<TextLine>) {
    extra.retain(|l| !l.text.trim().is_empty());
    extra.sort_by(|a, b| b.width.total_cmp(&a.width));
    for line in extra {
        if !lines.iter().any(|other| covers(other, &line)) {
            lines.push(line);
        }
    }
}

/// Whether two line boxes overlap by more than 30 % of the smaller one.
fn covers(a: &TextLine, b: &TextLine) -> bool {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if w <= 0.0 || h <= 0.0 {
        return false;
    }
    w * h > 0.3 * (a.width * a.height).min(b.width * b.height)
}

/// Scale down if too wide, read the image in row bands; boxes in `image` pixels.
fn whole_pass(engine: &dyn Engine, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
    let (max_w, max_h) = engine.max_size();
    let scaled;
    let (image, factor) = if image.width > max_w {
        let factor = f64::from(image.width) / f64::from(max_w);
        scaled = image.clone().into_standard_size(factor);
        (&scaled, factor)
    } else {
        (image, 1.0)
    };
    let mut lines = Vec::new();
    for (top, bottom) in tile_rows(image, max_h) {
        let tile = crop_rows(image, top, bottom);
        for mut line in engine.recognize(&tile)? {
            line.y += f64::from(top);
            for word in &mut line.words {
                word.shift(f64::from(top), factor);
            }
            lines.push(line);
        }
    }
    // Back to the caller's pixels (words were scaled above).
    for line in &mut lines {
        line.x *= factor;
        line.y *= factor;
        line.width *= factor;
        line.height *= factor;
    }
    Ok(lines)
}

/// Row ranges `[top, bottom)` of at most `max_h` rows that cover the image.
/// Each cut is moved up to the nearest blank row (all pixels about the same
/// colour) in the lower third of the tile, so a line of text is not cut in
/// half. Without a blank row the tile is cut at `max_h`.
pub fn tile_rows(image: &RgbaImage, max_h: u32) -> Vec<(u32, u32)> {
    let max_h = max_h.max(16);
    let mut tiles = Vec::new();
    let mut top = 0;
    while top < image.height {
        let limit = top.saturating_add(max_h);
        if limit >= image.height {
            tiles.push((top, image.height));
            break;
        }
        let lowest = top + max_h * 2 / 3;
        let cut = (lowest..limit)
            .rev()
            .find(|&y| is_blank_row(image, y))
            .unwrap_or(limit);
        tiles.push((top, cut));
        top = cut;
    }
    tiles
}

fn is_blank_row(image: &RgbaImage, y: u32) -> bool {
    let w = image.width as usize * 4;
    let row = &image.data[y as usize * w..(y as usize + 1) * w];
    let first = &row[..4];
    row.as_chunks::<4>()
        .0
        .iter()
        .all(|p| p.iter().zip(first).all(|(a, b)| a.abs_diff(*b) <= 12))
}

fn crop_rows(image: &RgbaImage, top: u32, bottom: u32) -> RgbaImage {
    let w = image.width as usize * 4;
    let data = image.data[top as usize * w..bottom as usize * w].to_vec();
    RgbaImage {
        width: image.width,
        height: bottom - top,
        data,
    }
}

/// Plain text in reading order: lines whose boxes share most of their height
/// form one row (joined left to right with a space); rows go top to bottom.
pub fn layout(lines: Vec<TextLine>) -> String {
    row_groups(lines)
        .into_iter()
        .map(|row| {
            row.iter()
                .flat_map(line_words)
                .map(|w| w.text)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Lines grouped by screen row (top to bottom), each row left to right.
fn row_groups(mut lines: Vec<TextLine>) -> Vec<Vec<TextLine>> {
    lines.retain(|l| !l.text.trim().is_empty());
    lines.sort_by(|a, b| center(a).total_cmp(&center(b)));
    let mut rows: Vec<Vec<TextLine>> = Vec::new();
    for line in lines {
        match rows.last_mut() {
            Some(row) if row.iter().any(|other| same_row(other, &line)) => row.push(line),
            _ => rows.push(vec![line]),
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| a.x.total_cmp(&b.x));
    }
    rows
}

/// The words of a line; a line without word boxes is one word.
fn line_words(l: &TextLine) -> Vec<Word> {
    let words = if l.words.is_empty() {
        vec![Word {
            text: l.text.trim().to_string(),
            x: l.x,
            y: l.y,
            width: l.width,
            height: l.height,
        }]
    } else {
        l.words.clone()
    };
    words
        .into_iter()
        .filter(|w| !w.text.trim().is_empty())
        .collect()
}

/// The words in reading order, one entry per line of text. Lines side by
/// side (table columns, a sidebar) stay separate entries, ordered left to
/// right within the same row of the screen, so a selection can follow one
/// column. A line is also split where the gap between two words is wider than
/// [`SPLIT_GAP`] line heights. A line without word boxes is one word.
pub fn rows(lines: Vec<TextLine>) -> Vec<Vec<Word>> {
    let mut out = Vec::new();
    for l in row_groups(lines).iter().flatten() {
        let mut part: Vec<Word> = Vec::new();
        for w in line_words(l) {
            if let Some(prev) = part.last()
                && w.x - (prev.x + prev.width) > SPLIT_GAP * l.height
            {
                out.push(std::mem::take(&mut part));
            }
            part.push(w);
        }
        if !part.is_empty() {
            out.push(part);
        }
    }
    out
}

/// A gap wider than this many line heights splits a line in two.
const SPLIT_GAP: f64 = 2.5;

fn center(line: &TextLine) -> f64 {
    line.y + line.height / 2.0
}

fn same_row(a: &TextLine, b: &TextLine) -> bool {
    let overlap = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    overlap > 0.5 * a.height.min(b.height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(text: &str, x: f64, y: f64, width: f64, height: f64) -> TextLine {
        TextLine {
            text: text.into(),
            x,
            y,
            width,
            height,
            words: Vec::new(),
        }
    }

    fn word(text: &str, x: f64) -> Word {
        Word {
            text: text.into(),
            x,
            y: 50.0,
            width: 40.0,
            height: 20.0,
        }
    }

    #[test]
    fn utf16_words_gives_ranges_in_utf16_units() {
        assert_eq!(
            utf16_words("  Hi  there "),
            vec![("Hi", 2, 2), ("there", 6, 5)]
        );
        // "é" is one UTF-16 unit, "😀" two.
        assert_eq!(utf16_words("café 😀x"), vec![("café", 0, 4), ("😀x", 5, 3)]);
        assert!(utf16_words("   ").is_empty());
    }

    #[test]
    fn rows_keep_word_boxes_in_reading_order() {
        let mut second = line("b c", 300.0, 50.0, 100.0, 20.0);
        second.words = vec![word("b", 300.0), word("c", 350.0)];
        let rows = rows(vec![
            second,
            line("a", 10.0, 50.0, 40.0, 20.0),
            line("top", 10.0, 0.0, 40.0, 20.0),
        ]);
        let text: Vec<Vec<&str>> = rows
            .iter()
            .map(|r| r.iter().map(|w| w.text.as_str()).collect())
            .collect();
        // Lines side by side stay separate, left one first.
        assert_eq!(text, vec![vec!["top"], vec!["a"], vec!["b", "c"]]);
        // A line without word boxes is one word with the line's box.
        assert_eq!(rows[1][0].x, 10.0);
    }

    #[test]
    fn rows_split_a_line_at_a_wide_gap() {
        // Height 20: a gap over 50 px splits ("b" ends at 90, "c" starts at 200).
        let mut l = line("a b c d", 10.0, 50.0, 400.0, 20.0);
        l.words = vec![
            word("a", 10.0),
            word("b", 50.0),
            word("c", 200.0),
            word("d", 245.0),
        ];
        let rows = rows(vec![l]);
        let text: Vec<Vec<&str>> = rows
            .iter()
            .map(|r| r.iter().map(|w| w.text.as_str()).collect())
            .collect();
        assert_eq!(text, vec![vec!["a", "b"], vec!["c", "d"]]);
    }

    #[test]
    fn detail_tiles_cover_the_image_with_overlap() {
        assert_eq!(detail_tiles(1000, 800), vec![(0, 0, 1000, 800)]);
        let tiles = detail_tiles(4000, 2000);
        // x starts 0, 1200, 2400 (last flush right); y starts 0, 400.
        let xs: Vec<u32> = tiles.iter().filter(|t| t.1 == 0).map(|t| t.0).collect();
        assert_eq!(xs, vec![0, 1200, 2400]);
        let ys: Vec<u32> = tiles.iter().filter(|t| t.0 == 0).map(|t| t.1).collect();
        assert_eq!(ys, vec![0, 400]);
        assert!(tiles.iter().all(|t| t.0 + t.2 <= 4000 && t.1 + t.3 <= 2000));
    }

    #[test]
    fn merge_adds_only_lines_not_already_found() {
        let mut lines = vec![line("found", 100.0, 100.0, 400.0, 30.0)];
        merge_missed(
            &mut lines,
            vec![
                // The same line again, and a piece of it cut at a tile edge.
                line("found", 102.0, 101.0, 398.0, 30.0),
                line("fou", 100.0, 100.0, 120.0, 30.0),
                // New: small text the first pass missed.
                line("IN", 20.0, 300.0, 30.0, 20.0),
                line("  ", 20.0, 400.0, 30.0, 20.0),
            ],
        );
        let text: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(text, vec!["found", "IN"]);
    }

    #[test]
    fn large_images_get_a_second_pass_in_tiles() {
        // The fake finds one line per call, at the top left of what it reads.
        struct Corner;
        impl Engine for Corner {
            fn max_size(&self) -> (u32, u32) {
                (8192, 8192)
            }
            fn recognize(&self, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
                Ok(vec![line(
                    &format!("{}", image.width),
                    0.0,
                    0.0,
                    50.0,
                    20.0,
                )])
            }
        }
        // Text-like ink everywhere, so no tile is skipped as blank.
        let mut image = white(1800, 100);
        ink(&mut image, 10, 90);
        let lines = lines_with(&Corner, &image).unwrap();
        // Whole image at (0,0); tile 2 at x 200 is new; tile 1 at (0,0) is a repeat.
        let found: Vec<(String, f64)> = lines.iter().map(|l| (l.text.clone(), l.x)).collect();
        assert_eq!(found, vec![("1800".into(), 0.0), ("1600".into(), 200.0)]);
        // Small images: one pass.
        assert_eq!(lines_with(&Corner, &white(800, 100)).unwrap().len(), 1);
        // A blank tile is not read: only the whole pass finds something.
        assert_eq!(lines_with(&Corner, &white(1800, 100)).unwrap().len(), 1);
    }

    fn white(width: u32, height: u32) -> RgbaImage {
        RgbaImage::new(width, height, vec![255; (width * height * 4) as usize]).unwrap()
    }

    /// Dark pixels in rows `[from, to)` (a "line of text").
    fn ink(image: &mut RgbaImage, from: u32, to: u32) {
        let w = image.width as usize * 4;
        for y in from..to {
            for x in (0..w).step_by(8) {
                image.data[y as usize * w + x..y as usize * w + x + 3].fill(0);
            }
        }
    }

    #[test]
    fn layout_orders_rows_top_to_bottom() {
        let text = layout(vec![
            line("second", 10.0, 50.0, 80.0, 20.0),
            line("first", 10.0, 10.0, 80.0, 20.0),
            line("third", 10.0, 90.0, 80.0, 20.0),
        ]);
        assert_eq!(text, "first\nsecond\nthird");
    }

    #[test]
    fn layout_joins_lines_on_one_row_left_to_right() {
        let text = layout(vec![
            line("Right", 400.0, 52.0, 60.0, 20.0),
            line("Second line 42", 10.0, 50.0, 180.0, 22.0),
            line("Top", 10.0, 10.0, 60.0, 20.0),
        ]);
        assert_eq!(text, "Top\nSecond line 42 Right");
    }

    #[test]
    fn layout_keeps_close_but_separate_rows_apart() {
        // Rows 4 px apart (tight line spacing) overlap by less than half.
        let text = layout(vec![
            line("a", 0.0, 0.0, 10.0, 20.0),
            line("b", 0.0, 16.0, 10.0, 20.0),
        ]);
        assert_eq!(text, "a\nb");
    }

    #[test]
    fn layout_drops_blank_lines_and_trims() {
        assert_eq!(layout(vec![]), "");
        let text = layout(vec![
            line("  ", 0.0, 0.0, 10.0, 10.0),
            line(" word ", 0.0, 30.0, 10.0, 10.0),
        ]);
        assert_eq!(text, "word");
    }

    #[test]
    fn short_images_are_one_tile() {
        assert_eq!(tile_rows(&white(10, 100), 300), vec![(0, 100)]);
        assert_eq!(tile_rows(&white(10, 300), 300), vec![(0, 300)]);
    }

    #[test]
    fn tall_images_are_cut_at_blank_rows() {
        let mut image = white(40, 700);
        // Text everywhere except a gap at rows 250..260.
        ink(&mut image, 0, 250);
        ink(&mut image, 260, 700);
        let tiles = tile_rows(&image, 300);
        assert_eq!(tiles[0], (0, 259));
        assert_eq!(tiles.last().unwrap().1, 700);
        for pair in tiles.windows(2) {
            assert_eq!(pair[0].1, pair[1].0, "tiles touch");
        }
        assert!(tiles.iter().all(|(a, b)| b - a <= 300));
    }

    #[test]
    fn without_a_blank_row_tiles_are_cut_at_the_limit() {
        let mut image = white(40, 650);
        ink(&mut image, 0, 650);
        assert_eq!(
            tile_rows(&image, 300),
            vec![(0, 300), (300, 600), (600, 650)]
        );
    }

    /// Engine that returns one line per tile, at the tile's top.
    struct Fake {
        max: (u32, u32),
        seen: std::sync::Mutex<Vec<(u32, u32)>>,
    }

    impl Engine for Fake {
        fn max_size(&self) -> (u32, u32) {
            self.max
        }
        fn recognize(&self, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
            let mut seen = self.seen.lock().unwrap();
            seen.push((image.width, image.height));
            Ok(vec![line(
                &format!("tile {}", seen.len()),
                0.0,
                0.0,
                10.0,
                10.0,
            )])
        }
    }

    #[test]
    fn recognize_with_reads_every_tile_in_order() {
        let fake = Fake {
            max: (1000, 300),
            seen: Default::default(),
        };
        let mut image = white(50, 650);
        ink(&mut image, 0, 650);
        let text = recognize_with(&fake, &image).unwrap();
        assert_eq!(text, "tile 1\ntile 2\ntile 3");
        assert_eq!(
            *fake.seen.lock().unwrap(),
            vec![(50, 300), (50, 300), (50, 50)]
        );
    }

    #[test]
    fn too_wide_images_are_scaled_down_first() {
        let fake = Fake {
            max: (100, 1000),
            seen: Default::default(),
        };
        recognize_with(&fake, &white(400, 200)).unwrap();
        assert_eq!(*fake.seen.lock().unwrap(), vec![(100, 50)]);
    }

    struct Empty;
    impl Engine for Empty {
        fn max_size(&self) -> (u32, u32) {
            (100, 100)
        }
        fn recognize(&self, _: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
            Ok(vec![])
        }
    }

    #[test]
    fn no_lines_is_no_text() {
        assert_eq!(
            recognize_with(&Empty, &white(10, 10)),
            Err(OcrError::NoText)
        );
        assert!(OcrError::NoText.to_string().starts_with("No text found"));
    }
}
