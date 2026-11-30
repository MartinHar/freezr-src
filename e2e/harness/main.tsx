// Renders the real overlay (or, with `?view=history` the main window, with
// `?view=scroll-editor` / `scroll-panel`,
// the scrolling capture editor / panel) in a plain browser, with `lib/ipc` swapped for
// `ipc.mock.ts` by vite.harness.config.ts.
import React from "react";
import ReactDOM from "react-dom/client";
import { Overlay } from "../../src/windows/Overlay/Overlay";
import { ScrollEditorWindow } from "../../src/windows/Scroll/ScrollEditorWindow";
import { ScrollPanel } from "../../src/windows/Scroll/ScrollPanel";
import { RecordControl } from "../../src/windows/Record/RecordControl";
import { RecordResult } from "../../src/windows/Record/RecordResult";
import { MainWindow } from "../../src/windows/Main/MainWindow";
import "../../src/styles.css";
import { initAccent } from "../../src/lib/accent";

const view = new URLSearchParams(location.search).get("view");
if (view) document.documentElement.dataset.window = view;

initAccent();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {view === "history" ? (
      <MainWindow />
    ) : view === "scroll-editor" ? (
      <ScrollEditorWindow />
    ) : view === "scroll-panel" ? (
      <ScrollPanel />
    ) : view === "rec-control" ? (
      <RecordControl />
    ) : view === "rec-result" ? (
      <RecordResult />
    ) : (
      <Overlay displayId={1} />
    )}
  </React.StrictMode>,
);
