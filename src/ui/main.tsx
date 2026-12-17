import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "../../styled-system/verdant.css";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw Error("Missing app root");
createRoot(root).render(<App />);
