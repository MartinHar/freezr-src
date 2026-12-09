# Freezr 1.1.0 — manual test plan

**Build under test:** `src-tauri/target/release/bundle/dmg/Freezr_1.1.0_aarch64.dmg` (Apple Silicon, ad-hoc signed), or the same file from the GitHub release.
**New in 1.1.0:** Copy text (OCR), selecting text on the screen with the cursor (⌥⇧T), Capture one window (⌥⇧W), and a fix for the ring toolbar menus.
**Estimated time:** about 60 minutes for sections 1–6, plus 20 minutes for section 7 (Windows) if you have a PC.

Mark each case **✅ pass**, **❌ fail** (write what happened), or **— not run**. For failures, note the exact steps, what you expected, what happened, and if possible a screenshot (taken with another tool) or a screen recording.

| Field | Value |
|---|---|
| Tester | |
| Date | |
| Mac model / chip | |
| macOS version | |
| Displays (built-in, external, scale) | |
| Toolbar style used (Settings → Toolbar) | |

## Default shortcuts

| Action | macOS |
|---|---|
| Capture an area | ⇧⌘X |
| Scrolling capture | ⌥⇧S |
| Record GIF | ⌥⇧R |
| **Select and copy text on the screen (new)** | **⌥⇧T** |
| **Capture one window (new)** | **⌥⇧W** |
| Open History | ⌥⇧H |
| Copy text in the toolbar / History (new) | ⇧⌘C |

## Test material to prepare

Open these before you start:

- **A web page with plain paragraphs**, for example a Wikipedia article in Safari.
- **A page in another language**, for example Russian or German Wikipedia. Add Armenian if you want to check it.
- **A Terminal window** with some command output (`ls -la` is fine).
- **A low-contrast sample:** light grey text on white, such as a page footer or disabled text.
- **Small text:** zoom a page out to about 10–11 px text (⌘− in Safari).
- **Two or three app windows that overlap:** Safari, Finder, Notes.
- **Notes or TextEdit** for pasting.

---

## 1. Install and upgrade

| ID | Steps | Expected | Result |
|---|---|---|---|
| 1.1 | Quit the running Freezr (menu bar icon → Quit). Open the DMG and drag Freezr to Applications, replacing the old one. | The copy finishes without errors. | |
| 1.2 | Open Freezr from Applications. If macOS blocks it, use System Settings → Privacy & Security → "Open Anyway" (README steps). | Freezr starts and the menu bar icon appears. | |
| 1.3 | Press ⇧⌘X. If macOS asks for Screen Recording permission again, grant it and restart Freezr. | After the permission is granted, the screen freezes and the selection hint shows. (A new prompt after an update is expected for unsigned builds.) | |
| 1.4 | Menu bar icon → Settings → Advanced. | Shows "Freezr 1.1.0". | |
| 1.5 | Settings → Shortcuts. | Lists Capture region, Scrolling capture, Record GIF, **Copy text (⌥⇧T)**, **Capture window (⌥⇧W)**, Open history. Your earlier custom shortcuts are kept. | |
| 1.6 | Open History (⌥⇧H). | Captures from before the update are still there. | |

## 2. Copy text from the selection toolbar

| ID | Steps | Expected | Result |
|---|---|---|---|
| 2.1 | Settings → Toolbar → **Island**. Press ⇧⌘X and drag over 2–3 paragraphs of the web page. | The toolbar shows a **Copy text** button (text-scan icon) left of Copy. Hovering it shows "Copy text · ⇧⌘C". | |
| 2.2 | Click **Copy text**. | "Reading text…" shows briefly, the overlay closes, and the toast says **"Text copied"**. | |
| 2.3 | Paste into Notes. | The text matches the page: words correct, one line per text line, lines in top-to-bottom order. Note any wrong characters. | |
| 2.4 | Open History. | The capture from 2.1 is there as an image. | |
| 2.5 | Capture the same paragraphs, then press **⇧⌘C** instead of clicking. | Same result as 2.2–2.3. | |
| 2.6 | Capture an area, then press **⌘C** (without Shift). | The **image** is copied (toast "Copied to clipboard"), not the text. | |
| 2.7 | Settings → Toolbar → **Arc fan**. Capture text, then open **More** (⋯). | The menu has **Copy text ⇧⌘C** above "Save as…". Clicking it copies the text as in 2.2. | |
| 2.8 | Repeat 2.7 with **Radial bloom**. | Same as 2.7. | |
| 2.9 | Draw an arrow and a text annotation ("TEST") on the selection, then Copy text. | The pasted text may include "TEST" (annotations are part of the image). Nothing breaks. | |
| 2.10 | **Redaction:** capture a paragraph, use **Redact (X)** over one word, then Copy text. | The redacted word is **not** in the pasted text. | |
| 2.11 | **Blur:** same as 2.10 with **Blur (B)**. | The blurred word is not in the text, or only as garbage. | |
| 2.12 | **No text:** select an empty area or a photo, then Copy text. | A red message: "No text found here. Select an area with text, or use Copy for the image." The overlay **stays open** with the selection. | |
| 2.13 | After 2.12, adjust the selection over text and Copy text again. | It works. | |
| 2.14 | Press Esc during "Reading text…" on a large area. | The overlay closes and nothing crashes. Note whether the text was copied anyway. | |

## 3. Select text with the cursor (⌥⇧T)

Works like Live Text in Preview: Freezr reads all the text on the screen, then you select the words you want with the mouse.

| ID | Steps | Expected | Result |
|---|---|---|---|
| 3.1 | Open a web article. Press **⌥⇧T**. | The screen freezes. The hint says "Reading the text on this screen…", then "Drag over the text to select it · ⌘A all · ⌘C copy · Esc cancel". Every word gets a faint accent-coloured highlight. The pointer is a text cursor over words. | |
| 3.2 | Press the mouse in the middle of one line and drag to the middle of the next line, then release. | Only the words from the start word to the end word are strongly highlighted (like selecting text in a document). A **Copy** button appears next to the selection. Nothing is copied yet. | |
| 3.3 | Press **⌘C**. Paste in Notes. | Exactly the selected words; the line break is kept. Toast "Text copied". The overlay closes. The capture is in History. | |
| 3.4 | ⌥⇧T, select some words, then press **Enter** (or click the **Copy** button). | Same as 3.3. | |
| 3.4a | **Columns:** open a page with text side by side (this test plan in Markdown Preview: the Steps / Expected table, or a page with a sidebar). ⌥⇧T, drag from a word in the left column down to a word a few lines lower in the **same column**. | Only the left column is highlighted; the text beside it is not. ⌘C gives just that column. Drag from the left column into the right one → both are taken. | |
| 3.4b | **Small text everywhere:** a full screen with an editor, a terminal and small UI labels (tab names, status bar). ⌥⇧T. | Every piece of text has a highlight, including small labels and terminal lines. Note anything left without one (take a screenshot). | |
| 3.5 | ⌥⇧T, select words, then **Shift-click** a word further on. | The selection extends to that word. | |
| 3.6 | ⌥⇧T, **double-click** a word. | The whole line is selected. | |
| 3.7 | ⌥⇧T, **⌘A**, ⌘C. | All the text on the screen is copied. | |
| 3.8 | ⌥⇧T, select words, then **Esc**. | The overlay closes; the clipboard is unchanged. | |
| 3.9 | ⌥⇧T on an empty desktop or a photo with no text. | "No text found on this screen · Esc cancel". | |
| 3.10 | ⇧⌘X, select an area (the toolbar appears), then press **⌥⇧T**. | The toolbar hides; only the words **inside your area** get the faint highlight; the hint says "Drag over the text to select it · … · Esc back". | |
| 3.10a | Drag over some words in the area, ⌘C, paste in Notes. | Exactly those words. The capture saved in History is the whole area you selected. | |
| 3.10b | Area selected → ⌥⇧T → **Esc**. | Back to the toolbar with the area and your annotations; a second Esc cancels. | |
| 3.10c | Area selected, redact one word, then ⌥⇧T. | The redacted word has no highlight and cannot be copied. | |
| 3.10d | Area selected → toolbar **Copy text** button (or ⇧⌘C). | Still copies all the text of the area at once. | |
| 3.11 | ⇧⌘X, then press ⌥⇧T **before** selecting anything. | Switches to text selection (as in 3.1). | |
| 3.12 | External monitor: press ⌥⇧T with text on both displays. | Text is highlighted on both; select and copy on either. | |
| 3.13 | Settings → Shortcuts → change Copy text to another combo (for example ⌃⌥T). Try the old and the new one. | The old combo does nothing; the new one works. Change it back afterwards. | |
| 3.14 | Try to set Copy text to ⇧⌘X (already used). | An error says the combo is used by "Capture region". | |
| 3.15 | Press `?` in the overlay. | The shortcut sheet lists "Select and copy text on the screen" (⌥⇧T), "Capture one window" (⌥⇧W) and "Copy text" (⇧⌘C). | |
| 3.16 | ⇧⌘X and read the hint at the top. | "Drag to select an area · ⌘A whole screen · ⌥⇧W window · ⌥⇧T copy text · Z magnifier · Esc cancel · ? all shortcuts". | |

## 4. Text recognition quality

Use ⌥⇧T, select the text (or ⌘A), ⌘C and paste each result in Notes. Rate each one: **good** (0–1 mistakes), **usable** (a few mistakes), or **poor**.

| ID | Content | Rating / notes |
|---|---|---|
| 4.1 | English paragraph (normal size) | |
| 4.2 | Russian paragraph | |
| 4.3 | German / French text with accents (ä, é, ß) | |
| 4.4 | Armenian text (expected to fail on macOS: note what happens) | |
| 4.5 | Mixed English + numbers (prices, dates, versions like 1.1.0) | |
| 4.6 | Terminal output (`ls -la`): columns, symbols | |
| 4.7 | Code in an editor (brackets, indentation) | |
| 4.8 | Small text (10–11 px) | |
| 4.9 | Light grey text on white | |
| 4.10 | White text on a dark background (dark mode page) | |
| 4.11 | Two columns side by side (expected: joined line by line across both columns) | |
| 4.12 | A large area (whole screen): time until "Text copied" (seconds) | |

## 5. Copy text in the editor window and History

| ID | Steps | Expected | Result |
|---|---|---|---|
| 5.1 | **Scrolling capture** (⌥⇧S) of a long article (5+ steps), then Finish. In the editor window click **Copy text** (or ⇧⌘C). | All the text from top to bottom; nothing doubled or missing where the steps join. The window closes with "Text copied". | |
| 5.2 | History: hover a screenshot card. | The hover bar shows **Copy text** (tooltip "Copy text · ⇧⌘C"). | |
| 5.3 | Click it. | "Reading text…", then "Text copied". Paste to check. | |
| 5.4 | Right-click a screenshot card. | The menu shows Copy, **Copy text**, Save as…, Open in editor, Show in Finder, Delete. Copy text works. | |
| 5.5 | Select a card and press **⇧⌘C**. | Text copied. **⌘C** still copies the image. | |
| 5.6 | Double-click a card (preview), then press ⇧⌘C, and also use the Copy text button in the preview bar. | Text copied both ways. | |
| 5.7 | Hover a **GIF** card and right-click it. | No Copy text anywhere for GIFs. | |
| 5.8 | Select 2 cards and press ⇧⌘C. | Message: "Copy text works on one capture at a time." | |
| 5.9 | Copy text on a history item with no text (for example a photo). | Red message "No text found…". | |

## 6. Capture one window (⌥⇧W)

Window mode is **only on after its hotkey**. A normal capture (⇧⌘X) never outlines windows.

| ID | Steps | Expected | Result |
|---|---|---|---|
| 6.1 | Press ⇧⌘X and move the mouse over windows. | **No** window is outlined. The hint mentions "⌥⇧W window". | |
| 6.2 | Arrange Safari, Finder and Notes so they overlap. Press **⌥⇧W** and **move the mouse without clicking**. | The window under the pointer gets an accent-coloured outline with a light tint, the rest is dimmed, and its size shows. The hint says "Capture window: click a window · or drag an area · Esc cancel". | |
| 6.3 | Move over an area where two windows overlap. | The **front** window is outlined. Menu bar, Dock and desktop are never outlined. | |
| 6.4 | Click once on Safari (no drag). | The selection becomes exactly the Safari window and the toolbar appears. | |
| 6.5 | Click **Copy** and paste into Notes or Preview (File → New from Clipboard). | The window edge to edge: no desktop strip, nothing cut off. The window shadow is not included (expected). | |
| 6.6 | Capture a window with another window partly covering it. | The covering part is in the image (expected: it's the frozen screen). | |
| 6.7 | Move a window partly off the screen, then capture it. | Only the visible part is selected. | |
| 6.8 | **External monitor:** a window across both displays; ⌥⇧W, click it on each display. | On each display, only that display's part is selected. | |
| 6.9 | ⌥⇧W, then **drag** starting inside a window. | A free area is selected, not the window. | |
| 6.10 | ⌥⇧W, click on the empty desktop. | Nothing is selected; the overlay stays. | |
| 6.11 | ⇧⌘X, then press **⌥⇧W** while the overlay is open (nothing selected). | Switches to window mode (outline on hover). | |
| 6.12 | ⌥⇧W, click a window, then Esc. | Esc cancels the whole capture. | |
| 6.13 | Full-screen app (Safari in full screen), then ⌥⇧W and hover. | The full-screen window is outlined and can be selected. | |
| 6.14 | Small windows (a Finder info window, Calculator). | Outlined and selectable. Note any window that cannot be picked. | |
| 6.15 | Settings → Shortcuts → change Capture window to another combo, try old and new; then try setting it to ⌥⇧T. | Old does nothing, new works; ⌥⇧T is refused as used by "Copy text". Change it back. | |

## 7. Ring toolbar menu fix

| ID | Steps | Expected | Result |
|---|---|---|---|
| 7.1 | Toolbar style **Arc fan**. Make a selection near the **bottom** of the screen so the ring sits over it, then open **More**. | Every menu item, including the ones lying over the selection's border, can be clicked. | |
| 7.2 | Hover the selection border between the small squares (outside the menu). | The 4-way move cursor appears and dragging moves the area (the feature from 1.0 still works). | |
| 7.3 | Drag a corner square. | Resizes as before. | |

## 8. Quick regression (features from 1.0)

| ID | Steps | Expected | Result |
|---|---|---|---|
| 8.1 | ⇧⌘X → select → arrow + text + numbered step + blur → ⌘C → paste in Notes. | The image includes all annotations. | |
| 8.2 | ⇧⌘X → select → ⌘S. | Saved to the folder; the toast's "Show" opens Finder. | |
| 8.3 | ⌥⇧S scrolling capture of a long page → Finish → Save. | A stitched long image. | |
| 8.4 | ⌥⇧R → select → record 5 s → Stop → Copy. | The GIF works when pasted (Slack or browser). | |
| 8.5 | Menu bar menu: recent captures, hover preview, click to copy, ⌥ to delete. | Works as in 1.0. | |
| 8.6 | Colour picker (I) and ruler (M) on a capture. | Work. | |
| 8.7 | Quit and reopen Freezr. | Settings and history are kept. | |

## 9. Windows (only if you have a PC)

Install `Freezr_1.1.0_x64-setup.exe` from the GitHub release.

| ID | Steps | Expected | Result |
|---|---|---|---|
| 9.1 | Ctrl+Shift+X → select text → Copy text → paste in Notepad. | Text copied. If it says "not available", add an OCR language (Settings → Time & language → Language) and retry. | |
| 9.2 | Alt+Shift+T → words highlighted → drag over some → Ctrl+C → paste in Notepad. | Exactly the selected words. | |
| 9.3 | Ctrl+Shift+X → hover windows: none outlined. Then **Alt+Shift+W** → hover Explorer / Edge windows → click one. | Exactly that window, without the invisible resize border. The taskbar and desktop are not outlined. | |
| 9.4 | Repeat 9.3 with display scaling at 150 %. | The outline matches the window exactly. | |
| 9.5 | History → Copy text on a card. | Text copied. | |

---

## Results summary

| Section | Pass | Fail | Not run |
|---|---|---|---|
| 1 Install | | | |
| 2 Toolbar Copy text | | | |
| 3 Hotkey | | | |
| 4 Quality | (ratings) | | |
| 5 Editor + History | | | |
| 6 Window capture | | | |
| 7 Ring menu fix | | | |
| 8 Regression | | | |
| 9 Windows | | | |

**Bugs found** (one line each, with the case ID):

-
