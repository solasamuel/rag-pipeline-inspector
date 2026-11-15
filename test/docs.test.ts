import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { USAGE } from "../apps/server/src/main";

const REPO = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");

function files(dir: string, test: (path: string) => boolean): string[] {
  return readdirSync(join(REPO, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(REPO, path)).isDirectory()) return files(path, test);
    return test(path) ? [path] : [];
  });
}

const DOCS = ["README.md", ...files("docs", (p) => p.endsWith(".md"))];
const ADAPTER_KINDS = ["in-memory", "chroma", "supabase", "file-directory"];

describe("TC-REL-001/002 documentation stays in sync with the code (TK-12.01.01–03)", () => {
  it("has a README with a quickstart, and every guide is linked from it", () => {
    const readme = read("README.md");
    expect(readme).toMatch(/^## Quickstart/m);
    for (const guide of [
      ...ADAPTER_KINDS.map((k) => `docs/adapters/${k}.md`),
      "docs/configuration.md",
      "docs/debugging.md",
      "docs/troubleshooting.md",
    ]) {
      expect(existsSync(join(REPO, guide)), guide).toBe(true);
      expect(readme, `README links ${guide}`).toContain(`](${guide})`);
    }
  });

  it("has no broken relative links or images", () => {
    const broken: string[] = [];
    for (const doc of DOCS) {
      for (const [, target] of read(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:|#)/.test(target!)) continue;
        const path = resolve(REPO, dirname(doc), target!.split("#")[0]!);
        if (!existsSync(path)) broken.push(`${doc} → ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("documents every CLI flag", () => {
    const readme = read("README.md");
    const flags = [...new Set(USAGE.match(/--[a-z-]+/g))];
    expect(flags.length).toBeGreaterThan(4);
    for (const flag of flags) expect(readme, flag).toContain(`\`${flag}`);
  });

  it("documents every environment variable the server reads", () => {
    const source = read("apps/server/src/config.ts");
    const vars = new Set([
      ...[...source.matchAll(/^\s+([A-Z][A-Z0-9_]+): "/gm)].map((m) => m[1]!),
      ...[...source.matchAll(/env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!),
    ]);
    expect(vars.size).toBeGreaterThan(15);
    const configuration = read("docs/configuration.md");
    const missing = [...vars].filter((v) => !configuration.includes(`\`${v}\``));
    expect(missing).toEqual([]);
  });

  it("quotes only error messages and hints that the code really produces", () => {
    // Quoted messages are blockquotes; ‹placeholders› stand for interpolated values.
    const quoted = [...read("docs/troubleshooting.md").matchAll(/^> (.+)$/gm)].map((m) => m[1]!);
    expect(quoted.length).toBeGreaterThan(8);
    const source = files("packages", (p) => /\/src\/.*\.ts$/.test(p))
      .concat(files("apps", (p) => /\/src\/.*\.tsx?$/.test(p)))
      .map(read)
      .join("\n")
      .replace(/\$\{[^}]*\}/g, "∗");
    const normalise = (text: string) =>
      text
        .replace(/‹[^›]*›/g, "∗")
        .replace(/`/g, "")
        .trim();
    const flat = source.replace(/`/g, "");
    const unknown = quoted.filter((q) => {
      const parts = normalise(q)
        .split("∗")
        .map((p) => p.trim())
        .filter(Boolean);
      // Every literal piece must appear in the source, in one string.
      return !parts.every((part) => flat.includes(part));
    });
    expect(unknown).toEqual([]);
  });

  it("the Supabase guide installs the same function the adapter calls", () => {
    const guide = read("docs/adapters/supabase.md");
    expect(guide).toContain("](../../sql/match_documents.sql)");
    expect(guide).toMatch(/match_documents\(/);
    expect(guide).toMatch(/vector\(\d+\)/);
    expect(read("sql/match_documents.sql")).toMatch(/create or replace function match_documents/);
  });

  it("every adapter guide shows a config entry for its kind", () => {
    for (const kind of ADAPTER_KINDS) {
      expect(read(`docs/adapters/${kind}.md`), kind).toContain(`"kind": "${kind}"`);
    }
  });

  it("keeps docs free of real-looking secrets", () => {
    for (const doc of DOCS) {
      expect(read(doc), doc).not.toMatch(
        /sk-ant-[A-Za-z0-9_-]{20,}|pa-[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{30,}\./,
      );
    }
  });
});

describe("the project is MIT licensed, consistently", () => {
  it("has a LICENSE with the MIT text and a copyright line", () => {
    const license = read("LICENSE");
    expect(license).toMatch(/^MIT License\n\nCopyright \(c\) \d{4} \S/);
    expect(license).toContain("Permission is hereby granted, free of charge");
  });

  it("declares MIT in every package manifest and the README", () => {
    for (const manifest of [
      "package.json",
      ...["apps", "packages"].flatMap((dir) =>
        readdirSync(join(REPO, dir)).map((name) => `${dir}/${name}/package.json`),
      ),
    ]) {
      expect(JSON.parse(read(manifest)).license, manifest).toBe("MIT");
    }
    expect(read("README.md")).toMatch(/^## License\n\n\[MIT\]\(LICENSE\)/m);
  });
});

describe("the sample store's Hubble constant scenario is scientifically accurate", () => {
  // Planck 2018 (67.4) and the 2001 HST Key Project (72) are both real measurements, and local
  // measurements today still give about 73 (the "Hubble tension"). Neither is "the current value":
  // the sample only shows an observatory that adopted one and archived a note with the other.
  const SURFACES = [
    "fixtures/sample-source.json",
    "fixtures/README.md",
    "docs/debugging.md",
    "CHANGELOG.md",
    "apps/web/src/components/Onboarding.tsx",
    "packages/core/test/adapters/sample.test.ts",
  ];

  it("never calls one Hubble constant current or the other superseded", () => {
    for (const path of SURFACES) {
      const text = read(path).replace(/\s+/g, " ");
      expect(text, path).not.toMatch(
        /superseded (hubble|2001)|superseded in 2019|current planck|current and (a )?superseded/i,
      );
    }
  });

  it("presents the 2001 value as an archived note, and the tension as unresolved", () => {
    const source = JSON.parse(read("fixtures/sample-source.json")) as {
      source: string;
      chunks: string[];
    }[];
    const archived = source.find((d) => d.source === "archive/cosmology-2001.md")!.chunks[0]!;
    expect(archived).toMatch(/archived/i);
    expect(read("fixtures/README.md")).toMatch(/Hubble tension/);
  });
});
