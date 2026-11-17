//! Date / time search for the History tab (SPEC F11: the search box matches
//! dates and times only).
//!
//! Every item gets a search text built from its local creation time in the
//! formats a user is likely to type: `17 nov 2026 november 2026-11-17
//! 17.11.2026 17/11/2026 11/17/2026 14:32`. The query is split into words and
//! every word must appear in that text (case-insensitive), so `nov 14:3` or
//! `2026-11` both match.

use chrono::{DateTime, Datelike, TimeZone};

/// The text a query is matched against, for one creation time.
pub fn search_text<Tz: TimeZone>(time: &DateTime<Tz>) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let (d, m, y) = (time.day(), time.month(), time.year());
    format!(
        "{d} {d:02} {short} {long} {y} {y}-{m:02}-{d:02} {d:02}.{m:02}.{y} {d}.{m}.{y} \
         {d:02}/{m:02}/{y} {d}/{m}/{y} {m:02}/{d:02}/{y} {m}/{d}/{y} {time}",
        short = time.format("%b"),
        long = time.format("%B"),
        time = time.format("%H:%M"),
    )
    .to_lowercase()
}

/// Whether every word of `query` is part of `text` (already lower case).
/// An empty query matches everything.
pub fn matches(text: &str, query: &str) -> bool {
    query
        .to_lowercase()
        .split_whitespace()
        .all(|word| text.contains(word))
}

/// [`search_text`] for a Unix time in milliseconds, in the computer's time zone.
pub fn local_search_text(created_at_ms: i64) -> String {
    match chrono::Local.timestamp_millis_opt(created_at_ms).single() {
        Some(t) => search_text(&t),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn at(offset_hours: i32, y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<FixedOffset> {
        FixedOffset::east_opt(offset_hours * 3600)
            .unwrap()
            .with_ymd_and_hms(y, mo, d, h, mi, 0)
            .unwrap()
    }

    #[test]
    fn matches_common_date_and_time_formats() {
        let text = search_text(&at(4, 2026, 11, 7, 14, 32));
        for q in [
            "7 nov",
            "07 Nov 2026",
            "November",
            "2026-11-07",
            "2026-11",
            "07.11.2026",
            "7/11/2026",
            "11/07/2026",
            "14:32",
            "14:3",
            "nov 14:32",
            "",
            "  ",
        ] {
            assert!(matches(&text, q), "{q:?} should match {text:?}");
        }
        for q in ["dec", "2025", "15:00", "screenshot", "nov 15:"] {
            assert!(!matches(&text, q), "{q:?} should not match {text:?}");
        }
    }

    #[test]
    fn uses_the_given_time_zone() {
        // 23:30 UTC on 31 Dec is already 1 Jan in UTC+4.
        let utc = at(0, 2026, 12, 31, 23, 30);
        let plus4 = utc.with_timezone(&FixedOffset::east_opt(4 * 3600).unwrap());
        assert!(matches(&search_text(&utc), "31 dec 2026 23:30"));
        assert!(matches(&search_text(&plus4), "1 jan 2027 03:30"));
    }
}
