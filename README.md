# Freezr

A fast, free screenshot and annotation tool for macOS and Windows, made for bug reports.

![Freezr: a checkout page marked up with numbered steps, a highlight, an arrow, a note and blurred card details, with the Arc toolbar open under the selection](docs/images/freezr.png)

Press a hotkey and the screen freezes. Select an area, mark it up, then copy or save it.
No account, no upload, no internet needed.

## What it does

- **Freeze and select:** menus and hover states stay put while you select. Pixel-exact sizes,
  a magnifier (`Z`), arrow keys to nudge, drag the border to move the area.
- **Annotate:** arrow, rectangle, ellipse, pen, highlighter, text, numbered steps, blur,
  redaction, pixel ruler and colour picker. Undo and redo.
- **Copy or save** as PNG or JPG in one keystroke.
- **Scrolling capture** of long pages and **GIF recording** of an area.
- **History** of recent captures, also in the menu bar.
- **Your look:** three toolbar styles and an accent colour (Settings → Appearance).
- **Private:** no telemetry, no network requests, captures never leave your computer.

## Download

Get the installer from the **[latest release](https://github.com/MartinHar/freezr/releases/latest)**:

| Your computer                                     | File                             |
| ------------------------------------------------- | -------------------------------- |
| Mac with Apple silicon (M1 and later)             | `Freezr_<version>_aarch64.dmg`   |
| Mac with an Intel processor                       | `Freezr_<version>_x64.dmg`       |
| Windows 10 (1903 or later) or 11, 64-bit          | `Freezr_<version>_x64-setup.exe` |

Requires macOS 14 or later. Each release also has `SHA256SUMS.txt` to check the downloads.

### macOS

1. Open the `.dmg` and drag **Freezr** into **Applications**, then open it.
2. Freezr is not notarized by Apple, so the first time macOS blocks it. Click **Done**, then
   go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run:
   `xattr -dr com.apple.quarantine /Applications/Freezr.app`
3. Allow **Screen Recording** when asked, then quit and reopen Freezr. macOS asks again after
   each update.

Freezr lives in the menu bar.

### Windows

Run the installer. If SmartScreen says "Windows protected your PC", click **More info →
Run anyway**. Freezr lives in the system tray. The Windows build has not yet been tried on a
real PC; please report problems.

## Shortcuts

| Action            | macOS | Windows      |
| ----------------- | ----- | ------------ |
| Capture an area   | ⌘⇧X   | Ctrl+Shift+X |
| Scrolling capture | ⌥⇧S   | Alt+Shift+S  |
| Record a GIF      | ⌥⇧R   | Alt+Shift+R  |
| Open History      | ⌥⇧H   | Alt+Shift+H  |

While capturing, press `?` to see every shortcut. Change them in Settings → Shortcuts.

## Build from source

Needs [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
git clone https://github.com/MartinHar/freezr.git
cd freezr
npm ci
npm run tauri dev
```

See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for tests and checks.

## License

[MIT](LICENSE). Third-party licences: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
