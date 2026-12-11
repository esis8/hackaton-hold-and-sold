import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("No se encontró la raíz de Hold & Sold.");
createRoot(root).render(<App />);
