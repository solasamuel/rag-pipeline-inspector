import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { apiBaseUrl } from "./api/base-url";
import { createApiClient } from "./api/client";
import "./styles.css";

const api = createApiClient({
  baseUrl: apiBaseUrl(import.meta.env),
  validate: import.meta.env.DEV,
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App api={api} />
  </StrictMode>,
);
