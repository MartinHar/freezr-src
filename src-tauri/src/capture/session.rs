//! Capture state machine: idle → capturing → frozen → idle.
//!
//! Pure logic (no Tauri), so the rules are unit-tested: a second trigger while
//! capturing or frozen is ignored, and a capture that finishes after the user
//! cancelled is thrown away.

use std::time::Instant;

use super::DisplayId;

pub type SessionId = u64;

#[derive(Debug, Clone, PartialEq)]
pub enum Phase {
    Idle,
    /// Frames are being grabbed.
    Capturing {
        session: SessionId,
        started: Instant,
    },
    /// Overlays show the frozen frames.
    Frozen {
        session: SessionId,
        started: Instant,
        displays: Vec<DisplayId>,
    },
}

#[derive(Debug)]
pub struct Session {
    phase: Phase,
    next_id: SessionId,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            phase: Phase::Idle,
            next_id: 1,
        }
    }
}

impl Session {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn phase(&self) -> &Phase {
        &self.phase
    }

    /// Start a capture. Returns `None` (ignored) unless idle.
    pub fn begin(&mut self, now: Instant) -> Option<SessionId> {
        if self.phase != Phase::Idle {
            return None;
        }
        let session = self.next_id;
        self.next_id += 1;
        self.phase = Phase::Capturing {
            session,
            started: now,
        };
        Some(session)
    }

    /// Frames for `session` are ready. Returns false if the session was
    /// cancelled meanwhile (the caller must drop the frames).
    pub fn freeze(&mut self, session: SessionId, displays: Vec<DisplayId>) -> bool {
        match self.phase {
            Phase::Capturing {
                session: current,
                started,
            } if current == session => {
                self.phase = Phase::Frozen {
                    session,
                    started,
                    displays,
                };
                true
            }
            _ => false,
        }
    }

    /// Back to idle. Returns true if something was active.
    pub fn reset(&mut self) -> bool {
        let was_active = self.phase != Phase::Idle;
        self.phase = Phase::Idle;
        was_active
    }

    /// When the hotkey for `session` was pressed, if it is still the current one.
    pub fn started(&self, session: SessionId) -> Option<Instant> {
        match self.phase {
            Phase::Capturing {
                session: s,
                started,
            }
            | Phase::Frozen {
                session: s,
                started,
                ..
            } if s == session => Some(started),
            _ => None,
        }
    }

    pub fn current(&self) -> Option<SessionId> {
        match self.phase {
            Phase::Idle => None,
            Phase::Capturing { session, .. } | Phase::Frozen { session, .. } => Some(session),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_to_frozen_to_idle() {
        let mut s = Session::default();
        let now = Instant::now();
        let id = s.begin(now).unwrap();
        assert!(matches!(s.phase(), Phase::Capturing { .. }));
        assert!(s.freeze(id, vec![1, 2]));
        assert!(matches!(s.phase(), Phase::Frozen { displays, .. } if displays == &vec![1, 2]));
        assert_eq!(s.started(id), Some(now));
        assert!(s.reset());
        assert_eq!(s.phase(), &Phase::Idle);
        assert!(!s.reset(), "reset when idle reports nothing to do");
    }

    #[test]
    fn double_trigger_is_ignored() {
        let mut s = Session::default();
        let id = s.begin(Instant::now()).unwrap();
        assert_eq!(s.begin(Instant::now()), None, "while capturing");
        assert!(s.freeze(id, vec![1]));
        assert_eq!(s.begin(Instant::now()), None, "while frozen");
        s.reset();
        assert!(s.begin(Instant::now()).is_some(), "works again once idle");
    }

    #[test]
    fn capture_finishing_after_cancel_is_dropped() {
        let mut s = Session::default();
        let id = s.begin(Instant::now()).unwrap();
        s.reset();
        assert!(!s.freeze(id, vec![1]));
        assert_eq!(s.phase(), &Phase::Idle);
    }

    #[test]
    fn stale_session_cannot_freeze_a_newer_one() {
        let mut s = Session::default();
        let old = s.begin(Instant::now()).unwrap();
        s.reset();
        let new = s.begin(Instant::now()).unwrap();
        assert_ne!(old, new);
        assert!(!s.freeze(old, vec![1]));
        assert_eq!(s.current(), Some(new));
        assert_eq!(s.started(old), None);
    }
}
