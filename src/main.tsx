import React from "react";
import ReactDOM from "react-dom/client";
import { MainWindow } from "./windows/Main/MainWindow";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MainWindow />
  </React.StrictMode>,
);
