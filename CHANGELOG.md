# Changelog

All notable changes to Freezr. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-11

### Security

- **Blur** no longer keeps any detail of what is under it. Before, short text such as card
  numbers could sometimes be worked out from the blurred blocks. Blur passwords and numbers
  again in images you made with an older version, or use Redact.
- **Clear history** also deletes the last copied recording and the last file dragged out of
  History. Both are deleted at start-up too, so copy a recording again after restarting Freezr.
- The app's windows can no longer load anything from the internet or open links by themselves.
- Updated libraries with known vulnerabilities (cookie, serde_json, url).

## [1.1.0] - 2026-12-09

### Added

- **Copy text** from a capture: recognises the text on your computer (macOS Vision,
  Windows OCR; nothing leaves the machine) and copies it. In the selection toolbar
  (⇧⌘C / Ctrl+Shift+C), the scrolling capture editor and History. Redacted or blurred
  text is never copied.
- **Select text on the screen** (⌥⇧T / Alt+Shift+T): the screen freezes and every word
  gets a faint highlight. Drag over the words you want (like selecting text in a document),
  then ⌘C / Ctrl+C, Enter or the Copy button. Text side by side (table columns, sidebars) is
  kept apart, so a drag down one column takes only that column. ⌘A selects all, double-click a
  line, Esc cancels.
  With an area already selected, ⌥⇧T offers only the words inside that area (Esc goes back
  to the toolbar).
- **Capture one window** (⌥⇧W / Alt+Shift+W): hovering outlines the window under the pointer;
  a click selects exactly that window. Pressing it while selecting an area switches to window
  mode. Without the hotkey, capture works as before.

### Fixed

- Menus of the Arc and Radial toolbars could not be clicked where they lay over the
  selection's edge.

### Known limitations

- Text recognition supports the languages of the operating system's engine (Armenian, for
  example, is not supported on macOS). On Windows an OCR language must be installed.
- Window capture takes the frozen screen inside the window's bounds: anything covering the
  window is included, and the window shadow is not.

## [0.1.0] - 2026-11-30

First public release.

### Added

- Global hotkeys (changeable): capture an area, scrolling capture, record a GIF, open History.
- Screen freeze on capture, on every display, with pixel-exact area selection, a magnifier,
  keyboard nudging and ⌘A / Ctrl+A for the whole screen.
- Annotation tools: arrow, rectangle, ellipse, pen, highlighter, text, numbered steps, blur,
  redaction, pixel ruler and colour picker, with undo / redo and a 40-colour palette.
- Three toolbar styles: Arc fan (default), Radial bloom and Island, and an accent colour
  (Settings → Appearance).
- Drag the selection border to move the area while annotating.
- Copy and save as PNG or JPG (quality setting), Save as…, optional standard size for Retina
  captures. Exported images are sRGB.
- Scrolling capture that stitches a long page while you scroll, with an editor window.
- GIF recording of an area with a countdown, frame-rate, length and width limits.
- History of recent captures with date search, preview, copy, save, edit again, delete with
  undo, and recent captures in the menu bar / tray menu with a hover preview (macOS) and
  ⌥ Option to delete.
- Settings for shortcuts, appearance, saving, recording, history, Dock icon and the version.
- Keyboard shortcut sheet (`?`), welcome window and Screen Recording permission guide.

### Known limitations

- macOS builds are not notarized by Apple and Windows builds are not code-signed; see the
  README for how to open them.
- Windows builds are tested automatically but not yet on a real Windows PC.
- No Windows on ARM build yet.

## [0.1.0-rc.1] - 2026-11-21

Release candidate for 0.1.0, to test the release process and the installers.
