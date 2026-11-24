import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import "./styles/shell-layout.css";
import "./styles/messages-prose.css";
import "./styles/composer.css";
import "./styles/work-panel.css";
import "./styles/api-waterfall.css";
import "./styles/dialogs.css";
import { App } from "./App.js";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
