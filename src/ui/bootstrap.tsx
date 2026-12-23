import { createRoot } from "react-dom/client";
import { App } from "./main.tsx";
import "../../styled-system/verdant.css";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing app root");
createRoot(root).render(<App />);

if (import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {
    console.warn("Offline startup unavailable");
  });
