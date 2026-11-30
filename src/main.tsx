import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { MainWindow } from "./windows/Main/MainWindow";
import { Overlay } from "./windows/Overlay/Overlay";
import { PermissionWindow } from "./windows/Permission/PermissionWindow";
import { ScrollEditorWindow } from "./windows/Scroll/ScrollEditorWindow";
import { ScrollBorder, ScrollPanel } from "./windows/Scroll/ScrollPanel";
import { ToastWindow } from "./windows/Toast/ToastWindow";
import { WelcomeWindow } from "./windows/Welcome/WelcomeWindow";
import { RecordBorder, RecordControl } from "./windows/Record/RecordControl";
import { RecordResult } from "./windows/Record/RecordResult";
import "./styles.css";
import { initAccent } from "./lib/accent";

// One frontend bundle for every window; the window label picks the view.
const label = getCurrentWebviewWindow().label;
let view: React.ReactNode;
if (label.startsWith("overlay-")) {
  document.documentElement.dataset.window = "overlay";
  view = <Overlay displayId={Number(label.slice("overlay-".length))} />;
} else if (label === "permission") {
  view = <PermissionWindow />;
} else if (label === "welcome") {
  view = <WelcomeWindow />;
} else if (label === "scroll-border") {
  document.documentElement.dataset.window = "scroll-border";
  view = <ScrollBorder />;
} else if (label === "scroll-panel") {
  document.documentElement.dataset.window = "scroll-panel";
  view = <ScrollPanel />;
} else if (label === "scroll-editor") {
  document.documentElement.dataset.window = "scroll-editor";
  view = <ScrollEditorWindow />;
} else if (label === "rec-border") {
  document.documentElement.dataset.window = "rec-border";
  view = <RecordBorder />;
} else if (label === "rec-control") {
  document.documentElement.dataset.window = "rec-control";
  view = <RecordControl />;
} else if (label === "rec-result") {
  document.documentElement.dataset.window = "rec-result";
  view = <RecordResult />;
} else if (label === "toast") {
  document.documentElement.dataset.window = "toast";
  view = <ToastWindow />;
} else {
  view = <MainWindow />;
}

initAccent();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{view}</React.StrictMode>,
);
