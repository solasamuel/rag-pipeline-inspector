import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("TC-FND-002 runtime and secret files are gitignored", () => {
  it.each([
    ".rag-inspector/embeddings-cache.json",
    ".env",
    ".env.local",
    "coverage/index.html",
    "apps/server/dist/index.js",
    "node_modules/x",
  ])("%s is ignored", (path) => {
    expect(execFileSync("git", ["check-ignore", path], { encoding: "utf8" }).trim()).toBe(path);
  });

  it(".env.example is not ignored", () => {
    expect(() => execFileSync("git", ["check-ignore", ".env.example"])).toThrow();
  });
});

describe("docs traceability is in sync with backlog and test plan", () => {
  it("docs:check passes", () => {
    expect(() =>
      execFileSync(
        "node",
        ["scripts/trace.mjs", "docs/product-backlog.json", "docs/test-plan.json", "--check"],
        {
          encoding: "utf8",
          stdio: "pipe",
        },
      ),
    ).not.toThrow();
  });
});
