# Freezr (source)

Source code of [Freezr](https://github.com/MartinHar/freezr), a screenshot and
annotation tool for macOS and Windows. Built with Tauri 2, Rust, React and TypeScript.

Users download Freezr from the public repository
**[MartinHar/freezr](https://github.com/MartinHar/freezr)**, which holds the README for users,
the releases and the issue tracker. The source can be read here, but it is not open source.

## Build

Needs [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) and the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev     # run in development
npm run tauri build   # installers in src-tauri/target/release/bundle/
```

Tests and checks: [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md).

## Release

1. `node scripts/bump-version.mjs <version>` and add a section to `CHANGELOG.md`.
2. Commit, then `git tag v<version> && git push origin main v<version>`.
   The Release workflow builds the installers into a draft release here.
3. `scripts/publish-release.sh v<version>` copies the files and notes to the public
   repository and publishes them there.

## License

Proprietary, all rights reserved: see [LICENSE](LICENSE). The app is distributed free of
charge under the Freezr License in the public repository.
