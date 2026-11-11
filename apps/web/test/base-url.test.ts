import { describe, expect, it } from "vitest";
import { apiBaseUrl } from "../src/api/base-url";

describe("apiBaseUrl", () => {
  it("uses VITE_API_URL when set", () => {
    expect(apiBaseUrl({ VITE_API_URL: "http://127.0.0.1:3334", PROD: true })).toBe(
      "http://127.0.0.1:3334",
    );
  });

  it("talks to the dev server's API port in development", () => {
    expect(apiBaseUrl({ PROD: false })).toBe("http://127.0.0.1:3333");
  });

  it("uses the page's own origin in a production build, where one server serves both", () => {
    expect(apiBaseUrl({ PROD: true })).toBe("");
  });
});
