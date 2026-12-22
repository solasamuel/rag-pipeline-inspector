import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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

describe("no tracked file carries the former company attribution", () => {
  // Built from parts so that this file does not contain the name it searches for.
  const name = new RegExp(["spear", "head"].join("") + "[\\s_-]*" + ["fin", "ance"].join(""), "i");
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter((path) => path && existsSync(path));

  it("in its path or contents", () => {
    const found = tracked.filter(
      (path) => name.test(path) || name.test(readFileSync(path, "latin1")),
    );
    expect(found).toEqual([]);
  });
});
