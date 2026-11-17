import { defineConfig, devices } from "@playwright/test";

// The overlay runs in a plain browser via the harness (no Tauri). WebKit is
// the engine Tauri uses on macOS; Edge (Windows CI) the one on Windows.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:5174",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "webkit",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
      },
    },
    // Windows CI only (PW_EDGE=1): Edge is the engine of WebView2, which
    // Tauri uses on Windows.
    ...(process.env.PW_EDGE
      ? [
          {
            name: "edge",
            use: {
              ...devices["Desktop Edge"],
              channel: "msedge",
              viewport: { width: 1280, height: 800 },
              deviceScaleFactor: 2,
            },
          },
        ]
      : []),
  ],
  webServer: {
    command: "npx vite --config vite.harness.config.ts",
    url: "http://localhost:5174",
    reuseExistingServer: !process.env.CI,
  },
});
