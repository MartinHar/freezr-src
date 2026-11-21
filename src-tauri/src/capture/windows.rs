//! Windows capture with Windows.Graphics.Capture (via `windows-capture`).
//! Requires Windows 10 1903+. Untested on real hardware (see the README's platform status).

use std::sync::mpsc;
use std::time::Duration;

use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFO, MONITORINFOEXW};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame as WgcFrame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

use windows_capture::capture::CaptureControl;

use super::{CaptureError, DisplayInfo, Frame, LatestFrame, Region, RegionStream, ScreenCapturer};

/// How long to wait for the first frame of a display.
const FRAME_TIMEOUT: Duration = Duration::from_secs(2);

pub struct WindowsCapturer;

type FrameResult = Result<(u32, u32, Vec<u8>), String>;

/// Stable id from the device name (`\\.\DISPLAY1`), FNV-1a.
fn id_from_device_name(name: &[u16]) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for &c in name.iter().take_while(|&&c| c != 0) {
        for b in c.to_le_bytes() {
            hash ^= u32::from(b);
            hash = hash.wrapping_mul(0x0100_0193);
        }
    }
    hash
}

fn display_info(monitor: &Monitor) -> Option<DisplayInfo> {
    let hmonitor = HMONITOR(monitor.as_raw_hmonitor());
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    // SAFETY: `info` is a valid MONITORINFOEXW with cbSize set.
    let ok = unsafe { GetMonitorInfoW(hmonitor, (&raw mut info).cast::<MONITORINFO>()) };
    if !ok.as_bool() {
        return None;
    }
    let rect = info.monitorInfo.rcMonitor;
    let (mut dpi_x, mut dpi_y) = (96u32, 96u32);
    // SAFETY: valid monitor handle and out pointers.
    let scale =
        match unsafe { GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) } {
            Ok(()) => f64::from(dpi_x) / 96.0,
            Err(_) => 1.0,
        };
    Some(DisplayInfo::from_physical(
        id_from_device_name(&info.szDevice),
        (rect.left, rect.top),
        (rect.right - rect.left) as u32,
        (rect.bottom - rect.top) as u32,
        scale,
    ))
}

fn monitors() -> Result<Vec<(Monitor, DisplayInfo)>, CaptureError> {
    let monitors = Monitor::enumerate()
        .map_err(|e| CaptureError::Failed(format!("enumerate monitors: {e}")))?;
    Ok(monitors
        .into_iter()
        .filter_map(|m| display_info(&m).map(|d| (m, d)))
        .collect())
}

/// Capture handler that keeps the first frame and stops.
struct OneFrame {
    tx: Option<mpsc::Sender<FrameResult>>,
}

impl GraphicsCaptureApiHandler for OneFrame {
    type Flags = mpsc::Sender<FrameResult>;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            tx: Some(ctx.flags),
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut WgcFrame,
        capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        if let Some(tx) = self.tx.take() {
            let result = frame.buffer().map_err(|e| e.to_string()).map(|buffer| {
                let (w, h) = (buffer.width(), buffer.height());
                let mut packed = Vec::new();
                (w, h, buffer.as_nopadding_buffer(&mut packed).to_vec())
            });
            let _ = tx.send(result);
        }
        capture_control.stop();
        Ok(())
    }
}

fn capture_monitor(monitor: Monitor, info: DisplayInfo) -> Result<Frame, CaptureError> {
    let (tx, rx) = mpsc::channel();
    let settings = Settings::new(
        monitor,
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Rgba8,
        tx,
    );
    let control = OneFrame::start_free_threaded(settings)
        .map_err(|e| CaptureError::Failed(format!("start capture: {e}")))?;
    let received = rx.recv_timeout(FRAME_TIMEOUT);
    let _ = control.stop();
    let (width, height, rgba) = match received {
        Ok(Ok(frame)) => frame,
        Ok(Err(e)) => return Err(CaptureError::Failed(format!("read frame: {e}"))),
        Err(_) => return Err(CaptureError::DisplayGone(info.id)),
    };
    Ok(Frame {
        display: info,
        width,
        height,
        rgba,
        native: None,
    })
}

/// Capture handler that crops every frame to the recorded region.
struct RegionFrames {
    sink: LatestFrame,
    region: Region,
}

impl GraphicsCaptureApiHandler for RegionFrames {
    type Flags = (LatestFrame, Region);
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        let (sink, region) = ctx.flags;
        Ok(Self { sink, region })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut WgcFrame,
        _capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let r = self.region;
        if !r.fits(frame.width(), frame.height()) {
            self.sink.fail(CaptureError::Failed(format!(
                "region {r:?} outside frame {}x{}",
                frame.width(),
                frame.height()
            )));
            return Ok(());
        }
        match frame.buffer_crop(r.x, r.y, r.x + r.width, r.y + r.height) {
            Ok(buffer) => {
                let mut packed = Vec::new();
                let rgba = buffer.as_nopadding_buffer(&mut packed).to_vec();
                self.sink.set(rgba);
            }
            Err(e) => eprintln!("[freezr] region frame: {e}"),
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        self.sink
            .fail(CaptureError::DisplayGone(self.region.display_id));
        Ok(())
    }
}

/// A running Windows.Graphics.Capture session of one region.
struct WinStream(CaptureControl<RegionFrames, Box<dyn std::error::Error + Send + Sync>>);

impl RegionStream for WinStream {
    fn stop(self: Box<Self>) {
        if let Err(e) = self.0.stop() {
            eprintln!("[freezr] stopping the region stream: {e}");
        }
    }
}

impl ScreenCapturer for WindowsCapturer {
    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(monitors()?.into_iter().map(|(_, d)| d).collect())
    }

    fn capture(&self, wanted: &DisplayInfo) -> Result<Frame, CaptureError> {
        let (monitor, info) = monitors()?
            .into_iter()
            .find(|(_, d)| d.id == wanted.id)
            .ok_or(CaptureError::DisplayGone(wanted.id))?;
        capture_monitor(monitor, info)
    }

    fn stream_region(
        &self,
        wanted: &DisplayInfo,
        region: Region,
        fps: u32,
        sink: LatestFrame,
    ) -> Result<Box<dyn RegionStream>, CaptureError> {
        let (monitor, info) = monitors()?
            .into_iter()
            .find(|(_, d)| d.id == wanted.id)
            .ok_or(CaptureError::DisplayGone(wanted.id))?;
        if !region.fits(info.pixel_width, info.pixel_height) {
            return Err(CaptureError::Failed("region outside the display".into()));
        }
        let settings = Settings::new(
            monitor,
            CursorCaptureSettings::WithCursor,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Custom(Duration::from_secs_f64(
                1.0 / f64::from(fps.max(1)),
            )),
            DirtyRegionSettings::Default,
            ColorFormat::Rgba8,
            (sink, region),
        );
        let control = RegionFrames::start_free_threaded(settings)
            .map_err(|e| CaptureError::Failed(format!("start region stream: {e}")))?;
        Ok(Box::new(WinStream(control)))
    }
}

#[cfg(test)]
mod real {
    use super::*;
    use crate::scroll::{Region, crop};
    use crate::stitch::{ImageRef, Stitcher};

    /// Captures the real screen. Needs a Windows desktop session; CI runs it
    /// with `cargo test real_capture -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a Windows desktop session"]
    fn real_capture() {
        let capturer = WindowsCapturer;
        let displays = capturer.displays().expect("list displays");
        for d in &displays {
            println!("display {d:?}");
        }
        let display = displays.first().expect("at least one display");
        let frame = capturer
            .capture(display)
            .expect("capture the first display");
        println!("frame {}x{}", frame.width, frame.height);
        assert_eq!(
            (frame.width, frame.height),
            (display.pixel_width, display.pixel_height),
            "frame size must match the display's pixel size"
        );
        assert_eq!(
            frame.rgba.len(),
            frame.width as usize * frame.height as usize * 4
        );
        let colors: std::collections::HashSet<&[u8; 4]> =
            frame.rgba.as_chunks::<4>().0.iter().collect();
        println!("distinct colours: {}", colors.len());

        // Same path as a scrolling capture step: crop a region and start stitching.
        let region = Region {
            display_id: display.id,
            x: frame.width / 4,
            y: frame.height / 4,
            width: frame.width / 2,
            height: frame.height / 2,
        };
        let pixels = crop(&frame.rgba, frame.width, frame.height, &region).expect("crop");
        let image = ImageRef::new(region.width, region.height, &pixels).expect("region image");
        let stitcher = Stitcher::new(image, 30_000);
        assert_eq!(stitcher.rows(), region.height);

        // A second capture of an unchanged screen must read as "not scrolled".
        let again = capturer.capture(display).expect("second capture");
        let pixels2 = crop(&again.rgba, again.width, again.height, &region).expect("crop");
        let mut stitcher = stitcher;
        let result = stitcher.push(ImageRef::new(region.width, region.height, &pixels2).unwrap());
        println!("second capture: {result:?}");
    }
}
