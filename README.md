# Freezr

A fast screenshot and annotation tool for macOS and Windows, built for QA work.
Press a hotkey, the screen freezes, select a region, annotate it (arrows, text,
numbered steps, blur), then copy or save it.

**Status: in development.** There is no release yet. The app currently starts in
the menu bar / tray with an empty main window; capture is not built yet.

## Privacy

Freezr has no telemetry and makes no network calls. Your captures never leave
your machine, and the app works fully offline.

## Requirements

- macOS 14 (Sonoma) or later, Apple Silicon or Intel
- Windows 10 version 1903 or later, or Windows 11 (x64 or arm64)

## Run in development

You need [Node.js](https://nodejs.org) 20 or later, [Rust](https://rustup.rs)
(stable), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/)
for your OS (on macOS: Xcode or the Xcode Command Line Tools).

```sh
npm install
npm run tauri dev
```

Freezr runs in the menu bar (macOS) or the system tray (Windows). On macOS it
has no Dock icon. Closing the window keeps it running; use **Quit Freezr** in
the menu bar menu to exit.

## Checks

```sh
npm run lint && npm run build && npm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check licenses
```

## License

[MIT](LICENSE). Only dependencies with permissive licenses are allowed
(checked by `cargo-deny` in CI).
