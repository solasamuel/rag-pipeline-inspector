import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createApiClient } from "./api/client";
import "./styles.css";

const api = createApiClient({
  baseUrl: import.meta.env.VITE_API_URL ?? "http://127.0.0.1:3333",
  validate: import.meta.env.DEV,
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App api={api} />
  </StrictMode>,
);
