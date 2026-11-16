// Browser harness for Playwright: the overlay without Tauri (`npm run e2e`).
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const mock = fileURLToPath(new URL("./e2e/harness/ipc.mock.ts", import.meta.url));

/** Replace every import of src/lib/ipc with the mock. */
function mockIpc(): Plugin {
  return {
    name: "freezr-mock-ipc",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer && !importer.endsWith("ipc.mock.ts") && /\/lib\/ipc(\.ts)?$/.test(source)) {
        return mock;
      }
      return null;
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL("./e2e/harness", import.meta.url)),
  plugins: [mockIpc(), react()],
  server: { port: 5174, strictPort: true },
});
