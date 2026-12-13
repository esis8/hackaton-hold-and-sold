import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./seller.css";

const root = document.getElementById("root");
if (!root) throw new Error("Could not find the Hold & Sold root element.");
createRoot(root).render(<App />);
