/**
 * Where the API lives. The packaged CLI serves the UI and API from one port, so a production
 * build calls its own origin; `vite dev` runs the UI on 5173 beside the API on 3333.
 */
export function apiBaseUrl(env: { VITE_API_URL?: string; PROD: boolean }): string {
  if (env.VITE_API_URL) return env.VITE_API_URL;
  return env.PROD ? "" : "http://127.0.0.1:3333";
}
