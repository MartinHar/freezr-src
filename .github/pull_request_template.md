## What and why

<!-- What does this change, and which issue does it close (Closes #123)? -->

## How it was tested

<!-- Automated tests added or changed. For capture, overlay, hotkeys, permissions or
clipboard changes: how you tried it on a real machine (OS, displays). -->

## Checklist

- [ ] `npm run lint`, `npm run build`, `npm test` and `npm run e2e` pass
- [ ] `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` and
      `cargo deny check licenses` pass
- [ ] macOS and Windows code changed together (if platform code changed)
- [ ] No new network requests, telemetry or secrets; new dependencies are permissively licensed
- [ ] `CHANGELOG.md` updated under "Unreleased" (for user-visible changes)
