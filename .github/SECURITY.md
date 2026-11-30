# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability** (GitHub private vulnerability reporting).
3. Describe the problem, the affected version and how to reproduce it.

You will get an answer within 7 days. Once a fix is released, you will be credited in the
changelog unless you prefer not to be.

## Supported versions

Only the latest release gets security fixes.

## Good to know

- Freezr makes no network requests and has no telemetry; captures stay on your computer.
- Release builds are **not signed** with an Apple Developer ID or a Windows code-signing
  certificate. Download Freezr only from the official
  [Releases page](https://github.com/MartinHar/freezr/releases) and check the files against
  `SHA256SUMS.txt` from the same release.
