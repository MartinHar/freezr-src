//! In-memory frame store and the `freezr://frame/<display_id>` protocol.
//!
//! The overlay fetches raw RGBA bytes (no PNG encoding on the hot path) and
//! draws them with `putImageData`. Frame size travels in the `capture-ready`
//! event, so the response is only the pixel bytes.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::{DisplayId, Frame};

pub const SCHEME: &str = "freezr";

#[derive(Default)]
pub struct FrameStore {
    frames: Mutex<HashMap<DisplayId, Arc<Frame>>>,
}

/// A protocol response, independent of Tauri so it can be unit-tested.
#[derive(Debug, PartialEq, Eq)]
pub struct ProtocolResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

impl ProtocolResponse {
    fn not_found() -> Self {
        Self {
            status: 404,
            content_type: "text/plain",
            body: b"not found".to_vec(),
        }
    }
}

impl FrameStore {
    /// Replace all frames with a new capture.
    pub fn replace(&self, frames: Vec<Frame>) {
        let mut map = self.frames.lock().expect("frame store lock");
        map.clear();
        for frame in frames {
            map.insert(frame.display.id, Arc::new(frame));
        }
    }

    /// Drop every frame (overlay closed). Frees the memory.
    pub fn clear(&self) {
        self.frames.lock().expect("frame store lock").clear();
    }

    pub fn get(&self, id: DisplayId) -> Option<Arc<Frame>> {
        self.frames
            .lock()
            .expect("frame store lock")
            .get(&id)
            .cloned()
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn len(&self) -> usize {
        self.frames.lock().expect("frame store lock").len()
    }

    /// Answer a request path such as `/frame/69733382` (query string ignored;
    /// the overlay adds `?v=<session>` so the webview never serves a cached frame).
    pub fn respond(&self, path: &str) -> ProtocolResponse {
        let path = path.split('?').next().unwrap_or_default();
        let id = path
            .trim_start_matches('/')
            .strip_prefix("frame/")
            .and_then(|rest| rest.parse::<DisplayId>().ok());
        let Some(frame) = id.and_then(|id| self.get(id)) else {
            return ProtocolResponse::not_found();
        };
        ProtocolResponse {
            status: 200,
            content_type: "application/octet-stream",
            body: frame.rgba.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::ScreenCapturer;
    use crate::capture::fake::{FakeCapturer, fake_pixel};

    fn store_with_fake_frames() -> FrameStore {
        let store = FrameStore::default();
        store.replace(FakeCapturer::two_displays().capture_all().unwrap());
        store
    }

    #[test]
    fn serves_the_raw_rgba_bytes_of_a_display() {
        let store = store_with_fake_frames();
        let res = store.respond("/frame/1");
        assert_eq!(res.status, 200);
        assert_eq!(res.content_type, "application/octet-stream");
        // Display 1 is 4 x 3 points at 2x: 8 x 6 pixels.
        assert_eq!(res.body.len(), 8 * 6 * 4);
        assert_eq!(&res.body[..4], &fake_pixel(1));

        let res = store.respond("/frame/2?v=7");
        assert_eq!(res.status, 200);
        assert_eq!(res.body.len(), 5 * 2 * 4);
        assert_eq!(&res.body[..4], &fake_pixel(2));
    }

    #[test]
    fn unknown_display_or_path_is_404() {
        let store = store_with_fake_frames();
        for path in ["/frame/99", "/frame/", "/frame/abc", "/other/1", "/", ""] {
            assert_eq!(store.respond(path).status, 404, "{path}");
        }
    }

    #[test]
    fn clear_frees_frames_and_then_404s() {
        let store = store_with_fake_frames();
        assert_eq!(store.len(), 2);
        store.clear();
        assert_eq!(store.len(), 0);
        assert_eq!(store.respond("/frame/1").status, 404);
    }

    #[test]
    fn replace_drops_frames_of_the_previous_capture() {
        let store = store_with_fake_frames();
        let mut one = FakeCapturer::two_displays();
        one.gone = vec![1];
        store.replace(one.capture_all().unwrap());
        assert_eq!(store.respond("/frame/1").status, 404);
        assert_eq!(store.respond("/frame/2").status, 200);
    }
}
