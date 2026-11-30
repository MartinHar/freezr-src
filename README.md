# Freezr

A fast, free screenshot and annotation tool for macOS and Windows, made for bug reports.

![Freezr: a checkout page marked up with numbered steps, a highlight, an arrow, a note and blurred card details, with the Arc toolbar open under the selection](docs/images/freezr.png)

Press a hotkey and the screen freezes. Select an area, mark it up with arrows, text,
numbered steps or blur, then copy or save it. No account, no upload, no internet needed.

## Features

- **Freeze and select:** one hotkey freezes the whole screen, so menus and hover states stay
  put while you select. Exact pixel sizes, a magnifier, and arrow keys to nudge.
- **Annotate:** arrow, rectangle, ellipse, pen, highlighter, text, numbered steps (they
  renumber themselves), blur and solid redaction, a pixel ruler and a colour picker.
- **Three toolbar styles:** Arc fan, Radial bloom or a classic bar (Settings → Toolbar).
- **Copy or save** as PNG or JPG in one keystroke. Retina captures can be saved at standard size.
- **Scrolling capture:** stitch a long page into one image while you scroll.
- **GIF recording:** record an area of the screen as a short GIF.
- **History:** your recent captures, searchable by date, to copy, save or edit again.
- **Keyboard first:** every action has a shortcut; press `?` to see them all.

## Download

Get the latest version from the **[Releases page](https://github.com/MartinHar/freezr/releases/latest)**.
Pick the file for your computer:

| Your computer                                        | File                         |
| ---------------------------------------------------- | ---------------------------- |
| Mac with Apple silicon (M1, M2, M3, M4 and later)    | `Freezr_<version>_aarch64.dmg` |
| Mac with an Intel processor                          | `Freezr_<version>_x64.dmg`   |
| Windows 10 (version 1903 or later) or 11, 64-bit     | `Freezr_<version>_x64-setup.exe` |

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip" means Apple silicon,
"Processor" means Intel.

Requirements: macOS 14 (Sonoma) or later; Windows 10 version 1903 or later, or Windows 11.

To check that a download is complete and unchanged, compare it with `SHA256SUMS.txt` from the
same release: on macOS run `shasum -a 256 -c SHA256SUMS.txt --ignore-missing` in the folder
with both files.

## Install on macOS

1. Open the `.dmg` and drag **Freezr** into **Applications**.
2. Open Freezr from Applications.

Freezr is **not notarized by Apple** (that needs a paid Apple Developer account, which this
project does not have). So the first time, macOS blocks it with a message like
_"Freezr" Not Opened_ or _Apple could not verify "Freezr" is free of malware_. Click **Done**
(not "Move to Trash"), then allow it in one of two ways:

**Option A: System Settings**

1. Open **System Settings → Privacy & Security**.
2. Scroll down to the **Security** section. Next to _"Freezr" was blocked to protect your Mac_,
   click **Open Anyway**.
3. Enter your Mac password if asked, then click **Open Anyway** again.

**Option B: Terminal**

```sh
xattr -dr com.apple.quarantine /Applications/Freezr.app
```

This removes the "downloaded from the internet" mark from the app, so macOS opens it normally.

You only do this once per installed version.

### Screen Recording permission

On first launch Freezr shows a short explanation, then macOS asks for **Screen Recording**
permission (System Settings → Privacy & Security → Screen Recording). Freezr needs it to see
the screen; it asks for nothing else. After you turn it on, quit and reopen Freezr.

**After each update** macOS asks for this permission again, because unsigned builds have no
stable identity that macOS can remember. If Freezr is listed but captures still fail, remove
it from the list with **−**, add it again with **+**, and reopen Freezr.

Freezr lives in the **menu bar** (no Dock icon by default). Its menu has **Capture an area**,
your recent captures, **Show all history…**, **Settings…** and **Quit Freezr**.

## Install on Windows

1. Run `Freezr_<version>_x64-setup.exe`.
2. Windows SmartScreen may show **"Windows protected your PC"**, because the installer is not
   signed. Click **More info**, then **Run anyway**.
3. Follow the installer. Freezr starts in the **system tray** (bottom right, maybe under ^).

Windows needs no extra permissions. The Windows version is built and tested automatically but
**has not yet been tried on a real Windows PC**. Please report anything that goes wrong.

## Privacy

- **No telemetry, no analytics, no accounts.** Freezr makes no network requests.
- **Works fully offline.** It never checks for updates by itself; Settings → Advanced has a
  button that opens the Releases page in your browser.
- **Your captures never leave your computer.** They go only where you save or paste them.
  History is stored on your computer and can be turned off in Settings → History.

## Shortcuts

Global shortcuts (change them in Settings → Shortcuts):

| Action             | macOS | Windows          |
| ------------------ | ----- | ---------------- |
| Capture an area    | ⌘⇧X   | Ctrl+Shift+X     |
| Scrolling capture  | ⌥⇧S   | Alt+Shift+S      |
| Record a GIF (again to stop) | ⌥⇧R | Alt+Shift+R |
| Open History       | ⌥⇧H   | Alt+Shift+H      |

While capturing:

| Key | Action |
| --- | ------ |
| Drag, or ⌘A / Ctrl+A | Select an area / the whole screen |
| ↑ ↓ ← → (Shift: 10 px) | Move the selection or the selected annotation |
| A R O P H T N B X M I | Arrow, Rectangle, Ellipse, Pen, Highlighter, Text, Numbered step, Blur, Redact, Ruler, Color picker |
| ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Shift+Z) | Undo / Redo |
| Scroll | Change the size of the tool or selected annotation |
| ⌘C / ⌘S / ⇧⌘S (Ctrl on Windows) | Copy / Save / Save as… |
| Esc | Back one step, or cancel |
| ? | Show every shortcut |

## Build from source

You need:

- [Node.js](https://nodejs.org) 22 or later
- [Rust](https://rustup.rs) (stable)
- The [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system
  (macOS: Xcode Command Line Tools, `xcode-select --install`; Windows: Microsoft C++ Build
  Tools and WebView2)

```sh
git clone https://github.com/MartinHar/freezr.git
cd freezr
npm ci
npm run tauri dev       # run in development
npm run tauri build     # build the installer (src-tauri/target/release/bundle/)
```

Tests and checks are described in [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## Platform status

| Platform                     | Built by CI | Tried on a real computer |
| ---------------------------- | ----------- | ------------------------ |
| macOS, Apple silicon (arm64) | yes         | yes                      |
| macOS, Intel (x86_64)        | yes         | not yet                  |
| Windows 10/11, x64           | yes         | not yet                  |
| Windows on ARM (arm64)       | not yet     | not yet                  |

## License

[MIT](LICENSE). Freezr uses only permissively licensed open source components; see
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
