//! macOS text recognition with Vision (`VNRecognizeTextRequest`), the engine
//! behind Live Text. Accurate level, language correction, and automatic
//! language detection (macOS 13+). Runs on the calling (background) thread.

use std::ptr;

use objc2::rc::{Allocated, Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, sel};
use objc2_foundation::{NSData, NSRange, NSRect, NSString};

use super::{Engine, OcrError, TextLine, Word};
use crate::output::RgbaImage;
use crate::settings::ImageFormat;

// Vision's classes are looked up by name; link the framework so they exist.
#[link(name = "Vision", kind = "framework")]
unsafe extern "C" {}

/// `VNRequestTextRecognitionLevelAccurate`.
const LEVEL_ACCURATE: isize = 0;

pub struct Vision;

impl Engine for Vision {
    fn max_size(&self) -> (u32, u32) {
        (8192, 4096)
    }

    /// Each call makes its own request and handler; Vision runs them in parallel.
    fn parallel(&self) -> bool {
        true
    }

    fn recognize(&self, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
        // Vision reads encoded image data; PNG keeps every pixel.
        let png = crate::output::encode(image, ImageFormat::Png, 100)
            .map_err(|e| OcrError::Failed(e.to_string()))?;
        autoreleasepool(|_| recognize_png(&png, image.width, image.height))
    }
}

fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, OcrError> {
    AnyClass::get(name)
        .ok_or_else(|| OcrError::Unavailable(format!("{} is missing", name.to_string_lossy())))
}

fn recognize_png(png: &[u8], width: u32, height: u32) -> Result<Vec<TextLine>, OcrError> {
    let request_class = class(c"VNRecognizeTextRequest")?;
    let handler_class = class(c"VNImageRequestHandler")?;
    let array_class = class(c"NSArray")?;
    let dictionary_class = class(c"NSDictionary")?;
    let data = NSData::with_bytes(png);

    // SAFETY: documented Vision / Foundation API, called with live objects
    // and the argument types the selectors declare. Returned objects are
    // used inside the caller's autorelease pool.
    unsafe {
        let request: Option<Retained<AnyObject>> = msg_send![request_class, new];
        let request = request.ok_or_else(|| OcrError::Failed("no text request".into()))?;
        let _: () = msg_send![&*request, setRecognitionLevel: LEVEL_ACCURATE];
        let _: () = msg_send![&*request, setUsesLanguageCorrection: true];
        let auto: bool = msg_send![
            &*request,
            respondsToSelector: sel!(setAutomaticallyDetectsLanguage:)
        ];
        if auto {
            let _: () = msg_send![&*request, setAutomaticallyDetectsLanguage: true];
        }

        let options: *mut AnyObject = msg_send![dictionary_class, dictionary];
        let allocated: Allocated<AnyObject> = msg_send![handler_class, alloc];
        let handler: Option<Retained<AnyObject>> = msg_send![
            allocated,
            initWithData: &*data,
            options: options
        ];
        let handler = handler.ok_or_else(|| OcrError::Failed("no image handler".into()))?;
        let requests: *mut AnyObject = msg_send![array_class, arrayWithObject: &*request];

        let mut error: *mut AnyObject = ptr::null_mut();
        let ok: bool = msg_send![&*handler, performRequests: requests, error: &mut error];
        if !ok {
            let detail = if error.is_null() {
                "unknown error".to_string()
            } else {
                let text: *mut NSString = msg_send![error, localizedDescription];
                text.as_ref().map_or_else(String::new, |s| s.to_string())
            };
            return Err(OcrError::Failed(detail));
        }

        let results: *mut AnyObject = msg_send![&*request, results];
        if results.is_null() {
            return Ok(Vec::new());
        }
        let count: usize = msg_send![results, count];
        let (w, h) = (f64::from(width), f64::from(height));
        let mut lines = Vec::with_capacity(count);
        for i in 0..count {
            let observation: *mut AnyObject = msg_send![results, objectAtIndex: i];
            let candidates: *mut AnyObject = msg_send![observation, topCandidates: 1usize];
            if candidates.is_null() {
                continue;
            }
            let n: usize = msg_send![candidates, count];
            if n == 0 {
                continue;
            }
            let best: *mut AnyObject = msg_send![candidates, objectAtIndex: 0usize];
            let text: *mut NSString = msg_send![best, string];
            let Some(text) = text.as_ref().map(|s| s.to_string()) else {
                continue;
            };
            // Normalised, origin at the bottom left.
            let to_pixels = |r: NSRect| {
                (
                    r.origin.x * w,
                    (1.0 - r.origin.y - r.size.height) * h,
                    r.size.width * w,
                    r.size.height * h,
                )
            };
            let rect: NSRect = msg_send![observation, boundingBox];
            let (x, y, width, height) = to_pixels(rect);
            // Each word's own box, for selecting text on the screen.
            let mut words = Vec::new();
            for (word, start, len) in super::utf16_words(&text) {
                let range = NSRange::new(start, len);
                let mut error: *mut AnyObject = ptr::null_mut();
                let boxed: *mut AnyObject =
                    msg_send![best, boundingBoxForRange: range, error: &mut error];
                if boxed.is_null() {
                    continue;
                }
                let r: NSRect = msg_send![boxed, boundingBox];
                let (x, y, width, height) = to_pixels(r);
                words.push(Word {
                    text: word.to_string(),
                    x,
                    y,
                    width,
                    height,
                });
            }
            lines.push(TextLine {
                text,
                x,
                y,
                width,
                height,
                words,
            });
        }
        Ok(lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> RgbaImage {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/ocr-sample.png");
        let img = image::open(path).unwrap().to_rgba8();
        RgbaImage::new(img.width(), img.height(), img.into_raw()).unwrap()
    }

    #[test]
    fn vision_reads_the_fixture_in_reading_order() {
        let text = super::super::recognize_with(&Vision, &fixture()).unwrap();
        assert_eq!(text, "Freezr reads this line\nSecond line 42 Right");
    }

    #[test]
    fn vision_gives_each_word_its_own_box_left_to_right() {
        let rows = super::super::rows(super::super::lines_with(&Vision, &fixture()).unwrap());
        let first: Vec<&str> = rows[0].iter().map(|w| w.text.as_str()).collect();
        assert_eq!(first, ["Freezr", "reads", "this", "line"]);
        // Boxes move right, stay on the line, and do not overlap.
        for pair in rows[0].windows(2) {
            assert!(pair[0].x + pair[0].width <= pair[1].x + 1.0, "{pair:?}");
            assert!((pair[0].y - pair[1].y).abs() < 10.0);
        }
        // "Right" is far to the right in the fixture (x = 500 of 640).
        let right = rows.last().unwrap().last().unwrap();
        assert_eq!(right.text, "Right");
        assert!(right.x > 450.0 && right.x < 520.0, "{right:?}");
    }

    #[test]
    fn vision_finds_no_text_in_a_blank_image() {
        let blank = RgbaImage::new(200, 100, vec![255; 200 * 100 * 4]).unwrap();
        assert_eq!(
            super::super::recognize_with(&Vision, &blank),
            Err(OcrError::NoText)
        );
    }
}

#[cfg(test)]
mod probe {
    use super::*;

    /// Manual probe: `OCR_PROBE=/path/to.png cargo test probe -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn probe_image() {
        let Ok(path) = std::env::var("OCR_PROBE") else {
            return;
        };
        let img = image::open(path).unwrap().to_rgba8();
        let img = RgbaImage::new(img.width(), img.height(), img.into_raw()).unwrap();
        let t = std::time::Instant::now();
        let _ = super::super::whole_pass(&Vision, &img).unwrap();
        println!("PROBE-T whole {:?}", t.elapsed());
        let t = std::time::Instant::now();
        let png = crate::output::encode(&img, ImageFormat::Png, 100).unwrap();
        println!(
            "PROBE-T encode {:?} ({} tiles)",
            t.elapsed(),
            super::super::detail_tiles(img.width, img.height).len()
        );
        let t = std::time::Instant::now();
        drop(png);
        let lines = super::super::lines_with(&Vision, &img).unwrap();
        println!("PROBE-T all {:?}", t.elapsed());
        let words: usize = lines.iter().map(|l| l.words.len()).sum();
        println!("PROBE lines={} words={}", lines.len(), words);
        for l in &lines {
            println!(
                "PROBE {:>5.0},{:>5.0} w{:>5.0} h{:>3.0} {}",
                l.x, l.y, l.width, l.height, l.text
            );
            for w in &l.words {
                println!(
                    "PROBE    word {:>7.1},{:>7.1} {:>6.1}x{:>5.1} {}",
                    w.x, w.y, w.width, w.height, w.text
                );
            }
        }
    }
}
