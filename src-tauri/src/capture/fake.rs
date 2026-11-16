//! Test double for [`ScreenCapturer`]: produces solid-colour frames.

use super::{CaptureError, DisplayInfo, Frame, Permission, Rect, ScreenCapturer};

pub struct FakeCapturer {
    pub displays: Vec<DisplayInfo>,
    /// Display ids that "disconnect" when captured.
    pub gone: Vec<u32>,
    pub denied: bool,
}

impl FakeCapturer {
    pub fn with_displays(displays: Vec<DisplayInfo>) -> Self {
        Self {
            displays,
            gone: Vec::new(),
            denied: false,
        }
    }

    /// A 2x laptop and a 1x external monitor, both tiny so tests stay fast.
    pub fn two_displays() -> Self {
        Self::with_displays(vec![
            DisplayInfo::from_logical(
                1,
                Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 4.0,
                    height: 3.0,
                },
                2.0,
            ),
            DisplayInfo::from_logical(
                2,
                Rect {
                    x: 4.0,
                    y: 0.0,
                    width: 5.0,
                    height: 2.0,
                },
                1.0,
            ),
        ])
    }
}

/// The colour every pixel of a fake frame of display `id` has.
pub fn fake_pixel(id: u32) -> [u8; 4] {
    [id as u8, 100, 200, 255]
}

impl ScreenCapturer for FakeCapturer {
    fn permission(&self) -> Permission {
        if self.denied {
            Permission::Denied
        } else {
            Permission::Granted
        }
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(self.displays.clone())
    }

    fn capture(&self, display: &DisplayInfo) -> Result<Frame, CaptureError> {
        if self.denied {
            return Err(CaptureError::PermissionDenied);
        }
        if self.gone.contains(&display.id) {
            return Err(CaptureError::DisplayGone(display.id));
        }
        let (w, h) = (display.pixel_width, display.pixel_height);
        Ok(Frame {
            display: display.clone(),
            width: w,
            height: h,
            rgba: fake_pixel(display.id).repeat((w * h) as usize),
            native: None,
        })
    }
}
