//! Windows text recognition with `Windows.Media.Ocr` (built into Windows 10
//! and 11). The engine uses the OCR languages installed for the user; images
//! larger than `OcrEngine.MaxImageDimension` are tiled / scaled by the caller.

use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize};

use super::{Engine, OcrError, TextLine, Word};
use crate::output::RgbaImage;

pub struct WindowsOcr {
    engine: OcrEngine,
    max: u32,
}

fn failed(e: windows::core::Error) -> OcrError {
    OcrError::Failed(e.message())
}

impl WindowsOcr {
    pub fn new() -> Result<Self, OcrError> {
        // WinRT needs the thread initialised; an "already initialised" result is fine.
        // SAFETY: plain call; no pointers.
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
            OcrError::Unavailable(
                "no OCR language is installed. Add one in Settings → Time & language → Language"
                    .into(),
            )
        })?;
        let max = OcrEngine::MaxImageDimension().map_err(failed)?;
        Ok(Self { engine, max })
    }
}

impl Engine for WindowsOcr {
    fn max_size(&self) -> (u32, u32) {
        (self.max, self.max)
    }

    fn recognize(&self, image: &RgbaImage) -> Result<Vec<TextLine>, OcrError> {
        let bgra: Vec<u8> = image
            .data
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[2], p[1], p[0], p[3]])
            .collect();
        let buffer = CryptographicBuffer::CreateFromByteArray(&bgra).map_err(failed)?;
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &buffer,
            BitmapPixelFormat::Bgra8,
            image.width as i32,
            image.height as i32,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(failed)?;
        let result = self
            .engine
            .RecognizeAsync(&bitmap)
            .and_then(|op| op.join())
            .map_err(failed)?;
        let lines = result.Lines().map_err(failed)?;
        let mut out = Vec::new();
        for i in 0..lines.Size().map_err(failed)? {
            let line = lines.GetAt(i).map_err(failed)?;
            let text = line.Text().map_err(failed)?.to_string_lossy();
            // A line's box is the union of its words' boxes.
            let words = line.Words().map_err(failed)?;
            let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
            let mut boxes = Vec::new();
            for j in 0..words.Size().map_err(failed)? {
                let word = words.GetAt(j).map_err(failed)?;
                let r = word.BoundingRect().map_err(failed)?;
                x0 = x0.min(f64::from(r.X));
                y0 = y0.min(f64::from(r.Y));
                x1 = x1.max(f64::from(r.X + r.Width));
                y1 = y1.max(f64::from(r.Y + r.Height));
                boxes.push(Word {
                    text: word.Text().map_err(failed)?.to_string_lossy(),
                    x: f64::from(r.X),
                    y: f64::from(r.Y),
                    width: f64::from(r.Width),
                    height: f64::from(r.Height),
                });
            }
            if x0 > x1 {
                continue;
            }
            out.push(TextLine {
                text,
                x: x0,
                y: y0,
                width: x1 - x0,
                height: y1 - y0,
                words: boxes,
            });
        }
        Ok(out)
    }
}
