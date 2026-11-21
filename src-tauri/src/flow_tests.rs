//! Step 11.4: the full non-GUI flows, end to end across modules, with fake
//! capturers instead of the OS. Each test runs one flow the way the app does,
//! minus windows and IPC:
//!
//! - capture → flatten → save → history row
//! - scroll steps → stitched image → history row
//! - region stream → recorder → GIF → history row
//!
//! Flattening (annotations) runs in the webview, so here it is the exact pixel
//! copy of the selection that the webview starts from, plus a mark painted in.

use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8};

use chrono::NaiveDate;

use crate::capture::fake::{FakeCapturer, fake_pixel};
use crate::capture::{CaptureError, DisplayInfo, Frame, Rect, Region, ScreenCapturer};
use crate::history::record::{self, Capture};
use crate::history::store::tests::temp_folder;
use crate::history::store::{Kind, ListQuery, Store};
use crate::output::{self, RgbaImage};
use crate::record::encode::encode_gif;
use crate::record::recorder::{self, Recorder, Spool, StopReason};
use crate::scroll;
use crate::settings::ImageFormat;
use crate::stitch::{ImageRef, Stitcher};

const NOW_MS: i64 = 1_763_380_800_000; // 2025-11-17 12:00 UTC

fn display(id: u32, width: f64, height: f64, scale: f64) -> DisplayInfo {
    DisplayInfo::from_logical(
        id,
        Rect {
            x: 0.0,
            y: 0.0,
            width,
            height,
        },
        scale,
    )
}

fn decode(path: &Path) -> image::RgbaImage {
    image::open(path).unwrap().to_rgba8()
}

/// The one history row, with its file and thumbnail on disk.
fn only_row(store: &Store) -> crate::history::store::HistoryItem {
    let page = store
        .list(&ListQuery {
            limit: 10,
            ..ListQuery::default()
        })
        .unwrap();
    assert_eq!(page.items.len(), 1);
    let item = page.items[0].clone();
    assert!(store.resolve(&item.history_path).unwrap().is_file());
    assert!(store.resolve(&item.thumb_path).unwrap().is_file());
    item
}

#[test]
fn capture_flatten_save_adds_a_history_row() {
    let root = temp_folder("flow-capture");
    // A Retina display: 40 × 30 points = 80 × 60 device pixels.
    let fake = FakeCapturer::with_displays(vec![display(1, 40.0, 30.0, 2.0)]);
    let frames = fake.capture_all().unwrap();
    let frame = &frames[0];
    assert_eq!((frame.width, frame.height), (80, 60));

    // Flatten: exact copy of the selection, then a 4 × 4 red mark at (2, 2).
    let region = Region {
        display_id: 1,
        x: 10,
        y: 8,
        width: 40,
        height: 30,
    };
    let mut pixels = scroll::crop(&frame.rgba, frame.width, frame.height, &region).unwrap();
    for y in 2..6 {
        for x in 2..6 {
            let i = (y * 40 + x) * 4;
            pixels[i..i + 4].copy_from_slice(&[255, 0, 0, 255]);
        }
    }
    let image = RgbaImage::new(40, 30, pixels).unwrap();

    // Save into the folder with the timestamp name.
    let now = NaiveDate::from_ymd_opt(2025, 11, 17)
        .unwrap()
        .and_hms_opt(12, 0, 0)
        .unwrap();
    let saved =
        output::save_in_folder(&root.join("Pictures"), now, &image, ImageFormat::Png, 90).unwrap();
    assert_eq!(saved.extension().unwrap(), "png");
    let png = decode(&saved);
    assert_eq!(png.dimensions(), (40, 30));
    assert_eq!(png.get_pixel(3, 3).0, [255, 0, 0, 255]);
    assert_eq!(png.get_pixel(20, 20).0, fake_pixel(1));
    assert_eq!(png.as_raw(), &image.data);

    // History row pointing at the saved file; the history copy has the same pixels.
    let store = Store::open(&root.join("history")).unwrap();
    let capture = Capture::Image {
        image: image.clone(),
        kind: Kind::Image,
    };
    record::add(&store, true, &capture, Some(&saved), NOW_MS).unwrap();
    let item = only_row(&store);
    assert_eq!(item.kind, Kind::Image);
    assert_eq!((item.width, item.height), (40, 30));
    assert_eq!(item.saved_path.as_deref(), Some(saved.to_str().unwrap()));
    assert_eq!(
        decode(&store.resolve(&item.history_path).unwrap()).as_raw(),
        &image.data
    );

    let _ = std::fs::remove_dir_all(&root);
}

/// A display showing a window onto a tall page; `scroll_to` moves the page.
struct ScrollingPage {
    display: DisplayInfo,
    page: Vec<u8>,
    offset: Mutex<u32>,
}

impl ScrollingPage {
    /// Every row has its own colour pattern, so overlaps are unambiguous.
    fn new(width: u32, view_height: u32, page_height: u32) -> Self {
        let page = (0..page_height)
            .flat_map(|y| {
                (0..width).flat_map(move |x| {
                    let v = y.wrapping_mul(2_654_435_761).rotate_left(x % 32);
                    [(v >> 24) as u8, (v >> 16) as u8, (y % 256) as u8, 255]
                })
            })
            .collect();
        Self {
            display: display(1, f64::from(width), f64::from(view_height), 1.0),
            page,
            offset: Mutex::new(0),
        }
    }

    fn scroll_to(&self, y: u32) {
        *self.offset.lock().unwrap() = y;
    }
}

impl ScreenCapturer for ScrollingPage {
    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(vec![self.display.clone()])
    }

    fn capture(&self, display: &DisplayInfo) -> Result<Frame, CaptureError> {
        let (w, h) = (display.pixel_width, display.pixel_height);
        let top = *self.offset.lock().unwrap();
        let start = (top * w * 4) as usize;
        Ok(Frame {
            display: display.clone(),
            width: w,
            height: h,
            rgba: self.page[start..start + (w * h * 4) as usize].to_vec(),
            native: None,
        })
    }
}

#[test]
fn scroll_steps_stitch_into_the_full_page_and_add_a_history_row() {
    let root = temp_folder("flow-scroll");
    let (width, view, page_height) = (32, 120, 400);
    let page = ScrollingPage::new(width, view, page_height);
    let region = Region {
        display_id: 1,
        x: 0,
        y: 0,
        width,
        height: view,
    };
    let grab = || {
        let d = page.displays().unwrap().remove(0);
        let f = page.capture(&d).unwrap();
        scroll::crop(&f.rgba, f.width, f.height, &region).unwrap()
    };

    let first = grab();
    let mut stitcher = Stitcher::new(
        ImageRef::new(width, view, &first).unwrap(),
        scroll::max_rows_for(width, view),
    );
    // Uneven scroll steps, the last one shorter than the rest.
    for top in [50, 130, 200, 280] {
        page.scroll_to(top);
        let next = grab();
        stitcher
            .push(ImageRef::new(width, view, &next).unwrap())
            .unwrap();
    }
    assert_eq!(stitcher.steps(), 5);
    assert_eq!(stitcher.rows(), page_height);
    let stitched = stitcher.into_rgba();
    assert!(
        stitched == page.page,
        "stitched image differs from the page"
    );

    let store = Store::open(&root.join("history")).unwrap();
    let capture = Capture::Image {
        image: RgbaImage::new(width, page_height, stitched).unwrap(),
        kind: Kind::Scroll,
    };
    record::add(&store, true, &capture, None, NOW_MS).unwrap();
    let item = only_row(&store);
    assert_eq!(item.kind, Kind::Scroll);
    assert_eq!((item.width, item.height), (width, page_height));
    assert_eq!(item.saved_path, None);

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn region_stream_records_a_gif_and_adds_a_history_row() {
    let root = temp_folder("flow-gif");
    let fake = FakeCapturer::with_displays(vec![display(3, 40.0, 30.0, 2.0)]);
    let d = fake.displays().unwrap().remove(0);
    let region = Region {
        display_id: 3,
        x: 4,
        y: 4,
        width: 48,
        height: 36,
    };
    let sink = crate::capture::LatestFrame::default();
    let stream = fake.stream_region(&d, region, 10, sink.clone()).unwrap();

    // 1 s maximum at 10 fps: the recorder stops by itself.
    let spool = Spool::create(&root.join("spool")).unwrap();
    let mut rec = Recorder::new(spool, region.width, region.height, 10, 1);
    let control = AtomicU8::new(recorder::RUN);
    let (reason, end) = recorder::run(&sink, &mut rec, &control, |_| {});
    stream.stop();
    assert_eq!(reason, StopReason::MaxLength);
    let (spool, recording) = rec.finish(end);
    // The duration counts from the first frame. Under load (the whole suite
    // in parallel) the fake stream's first frame can miss the first 100 ms
    // tick, so 900 ms is allowed; never more than the 1 s limit.
    assert!(
        (900..=1000).contains(&recording.duration_ms),
        "duration {} ms",
        recording.duration_ms
    );
    // The GIF plays exactly as long as the recording.
    let delays: u32 = recording.frames.iter().map(|f| u32::from(f.delay_cs)).sum();
    assert_eq!(u64::from(delays) * 10, recording.duration_ms);

    let gif_path = spool.gif_path();
    let encoded = encode_gif(
        &recording,
        2560,
        &gif_path,
        &AtomicBool::new(false),
        |_, _| {},
    )
    .unwrap();
    assert_eq!((encoded.width, encoded.height), (48, 36));
    let bytes = std::fs::read(&gif_path).unwrap();
    assert_eq!(record::gif_size(&bytes), Some((48, 36)));
    // The first frame shows the streamed display colour.
    let mut decoder = gif::DecodeOptions::new();
    decoder.set_color_output(gif::ColorOutput::RGBA);
    let mut decoder = decoder.read_info(bytes.as_slice()).unwrap();
    let frame = decoder.read_next_frame().unwrap().unwrap();
    assert_eq!(frame.buffer[..4], fake_pixel(3));

    let store = Store::open(&root.join("history")).unwrap();
    record::add(&store, true, &Capture::Gif { bytes }, None, NOW_MS).unwrap();
    let item = only_row(&store);
    assert_eq!(item.kind, Kind::Gif);
    assert_eq!((item.width, item.height), (48, 36));

    // Temporary frames are gone once the recording is done with.
    spool.remove();
    assert!(!spool.dir().exists());

    let _ = std::fs::remove_dir_all(&root);
}
