// Renders the real overlay in a plain browser, with `lib/ipc` swapped for
// `ipc.mock.ts` by vite.harness.config.ts.
import React from "react";
import ReactDOM from "react-dom/client";
import { Overlay } from "../../src/windows/Overlay/Overlay";
import "../../src/styles.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Overlay displayId={1} />
  </React.StrictMode>,
);
