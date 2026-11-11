import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { readJson, testApp } from "./helpers";

async function webDist() {
  const root = await mkdtemp(join(tmpdir(), "rpi-web-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "index.html"), "<!doctype html><title>RAG Pipeline Inspector</title>");
  await writeFile(join(root, "assets", "app-1a2b.js"), "console.log('app')");
  await writeFile(join(root, "..", "outside-web.txt"), "not for serving");
  return root;
}

const html = { headers: { accept: "text/html,application/xhtml+xml" } };

describe("TC-REL-003 production mode serves the UI and API on one port", () => {
  const appWithWeb = async () => {
    const { config, runtime } = testApp();
    return createApp({ config, ...runtime, webRoot: await webDist() });
  };

  it("serves index.html at /", async () => {
    const res = await (await appWithWeb()).request("/", html);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toContain("RAG Pipeline Inspector");
  });

  it("serves built assets with their content type", async () => {
    const res = await (await appWithWeb()).request("/assets/app-1a2b.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
  });

  it("falls back to index.html for client routes", async () => {
    const res = await (await appWithWeb()).request("/some/client/route", html);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("RAG Pipeline Inspector");
  });

  it("keeps API routes and JSON 404s for non-page requests", async () => {
    const app = await appWithWeb();
    expect(await readJson(await app.request("/health", html))).toMatchObject({ status: "ok" });
    const missing = await app.request("/assets/missing.js");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toMatch(/json/);
  });

  it("never serves files outside the web root", async () => {
    const app = await appWithWeb();
    for (const path of [
      "/../outside-web.txt",
      "/%2e%2e/outside-web.txt",
      "/assets/..%2f..%2foutside-web.txt",
    ]) {
      const res = await app.request(path);
      expect(await res.text(), path).not.toContain("not for serving");
    }
  });

  it("serves no UI without a web root (development uses Vite)", async () => {
    const { app } = testApp();
    expect((await app.request("/", html)).status).toBe(404);
  });
});
