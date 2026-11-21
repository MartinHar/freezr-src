# Contributing to Freezr

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug or asking for a feature

Use the [issue forms](https://github.com/MartinHar/freezr/issues/new/choose). For a bug, please
include your OS version, your display setup (how many screens, Retina / scaling) and the exact
steps. A Freezr screenshot of the problem helps a lot.

Security problems: please do **not** open an issue; see [SECURITY.md](SECURITY.md).

## Development setup

Requirements: [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) stable and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
npm ci
npm run tauri dev
```

The app code:

| Folder | What |
| --- | --- |
| `src/` | React + TypeScript UI (overlay, editor, main window, small windows) |
| `src-tauri/src/` | Rust: capture, hotkeys, output, history, recording, scrolling capture |
| `e2e/` | Playwright tests, run against a browser harness with a mocked Rust side |
| `docs/MANUAL_TESTS.md` | Checks that need a real machine (capture, hotkeys, permissions) |

Platform code lives behind traits with `cfg(target_os)`. A change for macOS needs the matching
Windows code in the same pull request (and the other way round).

## Checks

All of these must pass before a pull request is merged:

```sh
npm run lint          # ESLint + Prettier
npm run build         # TypeScript + Vite
npm test              # Vitest
npx playwright install webkit   # once
npm run e2e           # Playwright (WebKit)

cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo deny check licenses
```

Capture, the overlay, hotkeys, permissions and the clipboard cannot be fully tested
automatically. If you change them, say in the pull request how you tested on a real machine.

## Rules

- **License:** Freezr is MIT. New dependencies must have a permissive licence (MIT, Apache-2.0,
  BSD, ISC, Zlib, MPL-2.0…). No GPL, AGPL or LGPL. `cargo deny check licenses` enforces this
  for Rust. After changing dependencies, regenerate the licence list:
  `node scripts/third-party-licenses.mjs` (needs `cargo install cargo-about`).
- **Privacy:** no telemetry, analytics or network requests in the app.
- **No secrets** in the repository (keys, certificates, tokens).
- **UI:** keep it obvious. Show only what is needed now (tool options only for the active
  tool). Every icon button has a tooltip with its name and shortcut (`Arrow · A`) and an
  `aria-label`; hit areas are at least 32 × 32 px; the focus ring is always visible and
  everything works from the keyboard; Esc backs out one level. Every action confirms itself
  briefly (a toast), and errors say what to do, never just a code. One font (the system font),
  a 4 / 8 px spacing scale, the colour tokens in `src/styles.css`, and short, functional motion
  that turns off with Reduce motion.
- Write tests for new behaviour in the same pull request.

## Commit messages

Short, in the imperative, lower case, saying what changed: `fix: keep tooltips above ring
buttons`, `history: search by month name`. Keep one topic per commit.

## Releases (maintainers)

1. `node scripts/bump-version.mjs 0.2.0` (sets the version everywhere).
2. Add a `## [0.2.0] - YYYY-MM-DD` section to `CHANGELOG.md`.
3. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
4. The Release workflow builds the installers and creates a **draft** release with
   `SHA256SUMS.txt`. Download and check the files, then publish the draft.
