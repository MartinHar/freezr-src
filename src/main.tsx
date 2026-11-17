import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { MainWindow } from "./windows/Main/MainWindow";
import { Overlay } from "./windows/Overlay/Overlay";
import { PermissionWindow } from "./windows/Permission/PermissionWindow";
import { ToastWindow } from "./windows/Toast/ToastWindow";
import "./styles.css";

// One frontend bundle for every window; the window label picks the view.
const label = getCurrentWebviewWindow().label;
let view: React.ReactNode;
if (label.startsWith("overlay-")) {
  document.documentElement.dataset.window = "overlay";
  view = <Overlay displayId={Number(label.slice("overlay-".length))} />;
} else if (label === "permission") {
  view = <PermissionWindow />;
} else if (label === "toast") {
  document.documentElement.dataset.window = "toast";
  view = <ToastWindow />;
} else {
  view = <MainWindow />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{view}</React.StrictMode>,
);
