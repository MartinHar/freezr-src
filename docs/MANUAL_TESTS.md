# Manual tests

These are the checks that automated tests cannot cover: the OS, real displays, real hardware and other apps. Run them before every release, and after any change to capture, overlay, hotkeys, permissions, clipboard or recording.

Each check has an action and an expected result. Mark it ✅ pass, ❌ fail (write what happened), or — when it can't be run (for example, no second monitor). Note the date, the OS version and the build with your results.

Default shortcuts are listed below. If you changed them, use your own.

| Action | macOS | Windows |
|---|---|---|
| Capture | ⇧⌘X | Ctrl+Shift+X |
| Scrolling capture | ⌥⇧S | Alt+Shift+S |
| Record GIF | ⌥⇧R | Alt+Shift+R |
| Select and copy text | ⌥⇧T | Alt+Shift+T |
| Capture one window | ⌥⇧W | Alt+Shift+W |
| History | ⌥⇧H | Alt+Shift+H |

---

## macOS

Setup: a build from `npm run tauri build`, or `src-tauri/target/debug/bundle/macos/Freezr.app`. Use a second monitor with a different scale if you have one, for example the Retina laptop screen plus a 1× external monitor.

### Permissions

- [ ] **First run, no permission.** Remove Freezr from System Settings → Privacy & Security → Screen & System Audio Recording (or run `tccutil reset ScreenCapture com.martinhar.freezr`). Delete `launchedBefore` from `~/Library/Application Support/com.martinhar.freezr/settings.json`, then start Freezr. → The Welcome window shows the Screen Recording step. "Open System Settings" opens the right pane. After you allow it and restart Freezr, the step shows as done.
- [ ] **Capture without permission.** With the permission still off, press the capture shortcut. → The permission explainer window opens. There is no empty or black overlay, and no silent failure.
- [ ] **Permission revoked while running.** With Freezr running and the permission on, turn the permission off in System Settings, then capture. → The explainer appears again, or a clear message says what to do. Freezr does not crash.
- [ ] **Permission revoked during a GIF recording.** Start a recording, then turn the permission off. → The recording stops and a message says why. No broken file is left behind.

### Displays

- [ ] **Mixed scaling.** On a Retina screen plus a 1× monitor, capture on each one. → The frozen frame lines up exactly with the real screen on both. The size label shows device pixels (twice the points on Retina).
- [ ] **Selection across displays.** Start a selection on one display, then start one on the other. → The first selection clears. Only one selection exists at a time.
- [ ] **Display arrangement.** In System Settings → Displays, put the second monitor above or to the left of the main one, then capture on it. → The overlay covers exactly that display.
- [ ] **Display unplugged.** Capture once with both monitors. Unplug the external one, then capture again. → The overlay appears only on the remaining display. No error, and no window is left on an invisible screen.
- [ ] **Display plugged in.** Plug the monitor back in, then capture. → The overlay appears on both displays. The first capture may be a little slower.
- [ ] **Unplugged during recording.** Record a region on the external monitor, then unplug it. → The recording stops with a message. The app keeps working.

### Latency

- [ ] Turn on Settings → Advanced → "Show capture latency". Capture 10 times on each display. → Record the badge values. Target: under 100 ms; limit: 250 ms. The frozen frame should appear at once, with no flash of an old frame.

### Full-screen apps and Spaces

- [ ] **Full-screen app.** Open Safari or Keynote in full screen, then press the capture shortcut. → The overlay appears over the full-screen app, in the same Space, and the frame shows that app.
- [ ] **Other Space.** Switch to a second desktop (Space), then capture. → The overlay appears on the current Space, not on the one where Freezr was started.
- [ ] **Focus after Esc.** Type in a text editor, press the capture shortcut, then Esc. → Focus goes back to the text editor, and you can keep typing at once.

### Clipboard into real apps

Copy a capture with arrows, text and a blur (⌘C in the editor), then paste it into each app:

- [ ] **Slack or Teams message.** → The image pastes at the right size with sharp annotations.
- [ ] **Jira or Confluence** (in a browser). → The image pastes, or uploads as an attachment.
- [ ] **Preview** (File → New from Clipboard). → The size in Tools → Show Inspector equals the selection size (or half of it with "Retina screenshots at standard size" on).
- [ ] **Mail and Notes.** → The image pastes.
- [ ] **Clipboard format.** Set Settings → Saving → Format to JPG (the clipboard uses the same format), then repeat one paste. → It pastes, as JPG.
- [ ] **Copy a GIF file.** In the recording result window, click "Copy file", then paste in Finder and in Slack. → Finder pastes the GIF file, and Slack shows the animation.

### Drag out of History

- [ ] Drag a History card to the Desktop. → A PNG file is created.
- [ ] Drag a card into a Slack message, an email in Mail, and a Jira attachment field. → The image is attached.
- [ ] Drag a GIF card into Slack. → It animates.

### Sleep, wake and long running

- [ ] **Sleep and wake.** Close the lid (or use Apple menu → Sleep), wake the Mac, then press each shortcut. → All four shortcuts still work, and the overlay is placed correctly.
- [ ] **Sleep during a recording.** Start a recording, then put the Mac to sleep. → After wake, the recording has stopped or can be stopped. The GIF (if any) plays, and nothing hangs.
- [ ] **Running for a day.** Leave Freezr running for a working day and capture now and then. → No growing memory in Activity Monitor (Freezr below about 300 MB), and no slowdown.

### Hotkeys and other apps

- [ ] **Shortcut clash.** Set the capture shortcut to one another app already uses. → Settings says it is taken (or the OS refuses it), and the old shortcut keeps working.
- [ ] **Secure input.** With a password field focused (for example a browser login), press the capture shortcut. → Document what happens. macOS may block global shortcuts in secure input, which is acceptable if it is documented.

### Capture one window (step 15)

- [ ] Press ⇧⌘X and move the pointer over windows. → No window is outlined (window mode is off without its hotkey); the hint mentions ⌥⇧W.
- [ ] With Safari and Finder open, press ⌥⇧W and move the pointer without clicking. → Each window under the pointer is outlined (accent colour) with its size; where windows overlap, the front one wins. Menu bar, Dock and desktop are never outlined.
- [ ] Click a window. → The toolbar appears on exactly that window; Copy, then paste: the window edge to edge, no desktop around it.
- [ ] A window partly off screen, or across two monitors. → Only its part on the clicked display is selected.
- [ ] In window mode, drag over a window. → A free area is selected as before. Esc still cancels.
- [ ] Press ⇧⌘X, then ⌥⇧W while the overlay is open. → Switches to window mode.
- [ ] Settings → Shortcuts shows "Capture window"; change it and use the new combo. → Works.
- [ ] Note: anything covering the window at the moment of the capture is in the image, and the window shadow is not.

### Copy text (OCR, step 14)

- [ ] Capture a paragraph of a web page, then click toolbar **Copy text** (bar / island: the button left of Copy; Arc / Radial: More → Copy text), then paste in Notes. → Same text, line breaks in place, toast "Text copied", the capture is in History.
- [ ] Capture, then press ⇧⌘C. → Same as above.
- [ ] Press ⌥⇧T with a web page on screen. → "Reading the text on this screen…", then every word gets a faint highlight and the hint "Drag over the text to select it".
- [ ] Drag from the middle of one line to the middle of the next. → Only the words you crossed are highlighted strongly; a Copy button appears. ⌘C (or Enter, or the button), paste in Notes. → Exactly those words, with the line break.
- [ ] ⌥⇧T, ⌘A, ⌘C. → All the text on the screen. Double-click a line → that line. Shift-click → extends the selection. Esc → cancels, nothing copied.
- [ ] ⌥⇧T on a table or two columns of text; drag down one column. → Only that column is selected, not the text beside it.
- [ ] ⌥⇧T on a busy full screen (editor + terminal + small labels). → All text is highlighted, small text too.
- [ ] ⌥⇧T on an empty desktop. → "No text found on this screen".
- [ ] Select an area (toolbar up), then press ⌥⇧T. → Toolbar hides, only the words inside the area are highlighted; drag over some, ⌘C → exactly those words. Esc → back to the toolbar. A redacted word is never highlighted.
- [ ] Text in Russian, German, French (no setting changed). → Recognised. Note which languages fail (Armenian probably does).
- [ ] Redact one word, then Copy text. → That word is not in the pasted text.
- [ ] Select an area with no text (a photo or empty space), then Copy text. → "No text found…", the overlay stays open; a new selection tries again.
- [ ] History: hover a card → Copy text; right-click → Copy text; open the preview → ⇧⌘C. → Text copied each time. A GIF card has no Copy text.
- [ ] Scrolling capture of a long page → editor window → Copy text. → All the text, top to bottom, nothing doubled or missing at the joins.
- [ ] Small text (10–11 px), code in Terminal, light grey on white. → Note how good the result is.
- [ ] Settings → Shortcuts shows "Copy text"; change it and use the new combo. → Works.
- [ ] Arc / Radial toolbar near the bottom of the screen: open More so it lies over the selection's bottom edge. → Every item can be clicked.

### Security fixes (after 1.1.0)

- [ ] **Windows still load.** Open Settings and History, take a capture, do a scrolling capture, record a GIF. → Every window shows its content: thumbnails, the stitched image, the GIF preview, the accent colour.
- [ ] **Folder picker.** Settings → Saving → choose a folder. → The picker opens and the folder is used.
- [ ] **Blur.** Blur a line of text, then a photo. → A mosaic in roughly the area's colour; nothing of the text or photo can be made out. It does not flicker while dragging.
- [ ] **Clear history.** Record a GIF and copy it, drag a capture from History to the Desktop, then Settings → Clear history. → `~/Library/Caches/com.martinhar.freezr/copied` and `…/tmp/drag` are empty.

### Tray and Dock

- [ ] The menu bar icon is visible in both light and dark menu bars, and in the notch area.
- [ ] The tray recent captures open in the editor, and "Open History" opens the main window.
- [ ] With "Show Freezr in the Dock" on and then off, the main window stays usable and comes to the front.

---

## Windows

Setup: a build from the CI artifact or `npm run tauri build` on Windows. Status: **untested on real hardware** until this section has been run once.

### Permissions and first run

- [ ] **First run.** Start Freezr on a fresh user profile. → The Welcome window shows no permission step (Windows needs none), and "Start using Freezr" closes it.
- [ ] **SmartScreen.** The unsigned build shows a SmartScreen warning. → "More info → Run anyway" starts Freezr. This is expected until the build is signed.
- [ ] **Graphics Capture border.** Capture, and record a GIF. → Note whether Windows shows a yellow capture border, and whether it ends up in the image. It must not be in the image.

### Displays

- [ ] **Mixed scaling.** Use a 150 % or 125 % laptop screen with a 100 % monitor, and capture on each. → The frozen frame lines up exactly. The size label shows device pixels.
- [ ] **Fractional scaling.** At 125 %, draw an arrow and a ruler, then copy. → The ruler shows the correct pixel values, and the export is sharp.
- [ ] **Display unplugged** and plugged back in, as on macOS. → The overlay appears only on the connected displays.
- [ ] **Taskbar on another edge**, or auto-hide. → The overlay covers the whole display, including the taskbar.

### Latency

- [ ] Turn on "Show capture latency" and capture 10 times. → Record the values. Limit: 250 ms.

### Full-screen apps and focus

- [ ] **Full-screen app.** Capture over a full-screen browser (F11) and over a borderless game or video. → The overlay appears above the app. Exclusive full-screen games may not allow this; note the result.
- [ ] **Focus after Esc.** Press Esc in the overlay. → Focus returns to the previous app.
- [ ] **Elevated app.** Capture while an app run as administrator is focused. → Note whether the shortcut works. A non-elevated Freezr may not receive keys there; document it.

### Clipboard into real apps

- [ ] Paste a copied capture into Teams or Slack, Outlook, Word, Paint and a browser Jira field. → It pastes at the right size.
- [ ] Copy a GIF file from the result window and paste it in Explorer and in Teams or Slack. → The file is pasted, and the GIF animates where the app supports it.

### Drag out of History

- [ ] Drag a card to the Desktop, into Outlook, and into a Teams or Slack message. → The file is attached.

### Sleep, wake and long running

- [ ] Sleep and wake (Start → Power → Sleep), then press every shortcut. → They all work.
- [ ] Lock the screen with Win+L, unlock, then capture. → It works.
- [ ] Run Freezr for a day. → No growing memory in Task Manager.

### Capture one window

- [ ] Alt+Shift+W, hover windows (Explorer, Edge), click one. → Exactly that window, without the invisible resize border; the taskbar and desktop are never outlined. Try at 100 % and 150 % display scaling.

### Copy text (OCR)

- [ ] Capture text, then toolbar Copy text, then paste in Notepad. → Same text. If it says "not available", add an OCR language in Settings → Time & language → Language and try again.
- [ ] Alt+Shift+T, drag over words, Ctrl+C. → Exactly the selected words are pasted.
- [ ] Alt+Shift+W, hover and click a window. → That window is selected; without Alt+Shift+W no window is outlined.
- [ ] History → Copy text on a card. → Text copied.
- [ ] A long scrolling capture → Copy text. → All the text (Windows reads at most about 2600 px at a time; tiles must join cleanly).

### Tray

- [ ] The tray icon is visible in light and dark taskbars, and stays visible when pinned outside the overflow menu.
- [ ] Recent captures in the tray menu open in the editor.
