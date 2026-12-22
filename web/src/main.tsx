import { createRoot } from "react-dom/client";
import { start } from "./actions";
import { App } from "./App";
import "./app.css";

createRoot(document.getElementById("root")!).render(<App />);
start();
