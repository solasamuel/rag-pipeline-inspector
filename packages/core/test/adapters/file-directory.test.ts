import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { METRIC_SET, METRIC_SET_QUERY_VECTOR } from "@rpi/testing";
import { describe, expect, it, vi } from "vitest";
import { EmbeddingCache, FakeEmbeddingProvider, FileDirectoryAdapter } from "../../src";
import type { EmbeddingProvider } from "../../src";
import { describeAdapterContract } from "./contract";

const PARAGRAPH =
  "Returns are accepted within 30 days of delivery. Items must be unused and in their original packaging, with the receipt.";

async function tree(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "rpi-docs-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

/** Wraps a provider and records the texts of every embed() call. */
function counting(inner: EmbeddingProvider = new FakeEmbeddingProvider(64)) {
  const embedded: string[] = [];
  const provider: EmbeddingProvider = {
    id: inner.id,
    dimensions: inner.dimensions,
    embed: vi.fn(async (texts: string[], kind) => {
      if (kind === "document") embedded.push(...texts);
      return inner.embed(texts, kind);
    }),
  };
  return { provider, embedded };
}

async function connect(
  root: string,
  options: Record<string, unknown> = {},
  deps: Partial<ConstructorParameters<typeof FileDirectoryAdapter>[0]> = {},
) {
  const cachePath = join(await mkdtemp(join(tmpdir(), "rpi-cache-")), "embeddings-cache.json");
  const adapter = new FileDirectoryAdapter({
    embeddings: new FakeEmbeddingProvider(64),
    cache: new EmbeddingCache({ path: cachePath }),
    cwd: "/",
    ...deps,
  });
  await adapter.connect({ id: "docs", kind: "file-directory", options: { root, ...options } });
  return { adapter, cachePath };
}

const sources = async (adapter: FileDirectoryAdapter) =>
  [
    ...new Set(
      (await adapter.search("returns", { topK: 50, threshold: 0, includeRejected: true })).map(
        (c) => c.source,
      ),
    ),
  ].sort();

/** TD-METRIC-SET as one file per vector; documents embed to their metric-set vector. */
describeAdapterContract("FileDirectoryAdapter", async () => {
  const root = await tree(Object.fromEntries(METRIC_SET.map((m) => [m.source, m.text])));
  const byText = new Map(METRIC_SET.map((m) => [m.text, m.embedding]));
  const embeddings: EmbeddingProvider = {
    id: "metric-set",
    dimensions: 3,
    embed: async (texts, kind) =>
      texts.map((t) => (kind === "query" ? METRIC_SET_QUERY_VECTOR : byText.get(t)!)),
  };
  return (await connect(root, {}, { embeddings })).adapter;
});

describe("TC-ADP-020 FileDirectoryAdapter reads only allowed files under root", () => {
  it("indexes .txt and .md under root and skips everything else with warnings", async () => {
    const outer = await mkdtemp(join(tmpdir(), "rpi-outer-"));
    await writeFile(join(outer, "secret.txt"), "TOP SECRET: the launch codes are 0000.");
    const root = join(outer, "inner", "root");
    await mkdir(join(root, "docs", "deep"), { recursive: true });
    await mkdir(join(root, ".hidden"), { recursive: true });
    await mkdir(join(root, ".rag-inspector"), { recursive: true });
    await writeFile(join(root, "docs", "deep", "returns.md"), PARAGRAPH);
    await writeFile(join(root, "notes.txt"), PARAGRAPH.replace("30", "45"));
    await writeFile(join(root, "report.pdf"), "%PDF-1.7 binary");
    await writeFile(join(root, ".hidden", "private.md"), PARAGRAPH);
    await writeFile(join(root, ".rag-inspector", "embeddings-cache.md"), PARAGRAPH);
    await writeFile(join(root, "huge.md"), "x".repeat(6 * 1024 * 1024));
    await symlink("../../secret.txt", join(root, "link.txt"));
    await symlink("notes.txt", join(root, "alias.txt")); // inside root: allowed

    const { adapter } = await connect(root);
    expect(await sources(adapter)).toEqual(["alias.txt", "docs/deep/returns.md", "notes.txt"]);

    const warnings = adapter.warnings.join("\n");
    expect(warnings).toMatch(/link\.txt.*outside/);
    expect(warnings).toMatch(/\.hidden/);
    expect(warnings).toMatch(/\.rag-inspector/);
    expect(warnings).toMatch(/huge\.md.*5 MB/);
    expect(warnings).toMatch(/report\.pdf/);
    const all = await adapter.search("codes", { topK: 50, threshold: 0, includeRejected: true });
    expect(all.some((c) => c.text.includes("SECRET"))).toBe(false);
  });

  it("TC-SEC-009 never reads outside realpath(root) via include globs or symlinked dirs", async () => {
    const outer = await mkdtemp(join(tmpdir(), "rpi-outer-"));
    await writeFile(join(outer, "leak.md"), "OUTSIDE: private roadmap notes.");
    const root = join(outer, "root");
    await mkdir(root);
    await writeFile(join(root, "faq.md"), PARAGRAPH);
    await symlink(outer, join(root, "up"));
    await symlink("/etc", join(root, "etc"));

    const { adapter } = await connect(root, {
      include: ["../**/*.md", "/etc/**/*.md", "**/*.md"],
    });
    expect(await sources(adapter)).toEqual(["faq.md"]);
    const all = await adapter.search("notes", { topK: 50, threshold: 0, includeRejected: true });
    expect(all.some((c) => c.text.includes("OUTSIDE"))).toBe(false);

    const warnings = adapter.warnings.join("\n");
    expect(warnings).toMatch(/up.*outside root/);
    expect(warnings).toMatch(/etc.*outside root/);
    expect(warnings).toMatch(/include pattern "\.\.\/\*\*\/\*\.md".*outside root/);
    expect(warnings).toMatch(/include pattern "\/etc\/\*\*\/\*\.md".*outside root/);
  });

  it("surfaces skip warnings in the run's warnings", async () => {
    const root = await tree({ "a.md": PARAGRAPH, "b.pdf": "x" });
    const { adapter } = await connect(root);
    const warn = vi.fn();
    await adapter.search("q", { topK: 3, threshold: 0, includeRejected: true }, { warn });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/b\.pdf/));
  });

  it("honours include globs", async () => {
    const root = await tree({ "faq/a.md": PARAGRAPH, "blog/b.md": PARAGRAPH, "c.txt": PARAGRAPH });
    const { adapter } = await connect(root, { include: ["faq/**/*.md", "*.txt"] });
    expect(await sources(adapter)).toEqual(["c.txt", "faq/a.md"]);
  });

  it("rejects a missing root with a clear error", async () => {
    await expect(connect(join(tmpdir(), "rpi-does-not-exist-91"))).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/rpi-does-not-exist-91/),
    });
    await expect(
      new FileDirectoryAdapter({
        embeddings: new FakeEmbeddingProvider(8),
        cache: new EmbeddingCache({ path: "/tmp/x" }),
        cwd: "/",
      }).connect({
        id: "docs",
        kind: "file-directory",
        options: {},
      }),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/options\.root/),
    });
  });

  it("returns no chunks, with a warning, for a directory without documents", async () => {
    const root = await tree({ "readme.pdf": "x" });
    const { adapter } = await connect(root);
    const warn = vi.fn();
    expect(
      await adapter.search("q", { topK: 3, threshold: 0, includeRejected: true }, { warn }),
    ).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/No \.txt or \.md/));
  });
});

describe("TC-ADP-023 chunk ids and offsets are stable and accurate", () => {
  it("uses relativePath#ordinal ids and exact offsets, identically across runs", async () => {
    const file = [PARAGRAPH, PARAGRAPH.repeat(6), "Short tail."].join("\r\n\r\n");
    const root = await tree({ "policies/returns.md": file, "faq.txt": PARAGRAPH });
    const run = async () =>
      (await connect(root)).adapter.search("returns", {
        topK: 50,
        threshold: 0,
        includeRejected: true,
      });
    const first = await run();
    const second = await run();
    const ids = (chunks: typeof first) => chunks.map((c) => c.id).sort();
    expect(ids(first)).toEqual(ids(second));
    expect(ids(first)).toContain("policies/returns.md#0");
    expect(ids(first)).toContain("faq.txt#0");

    for (const chunk of first) {
      const { path, ordinal, charStart, charEnd } = chunk.metadata as {
        path: string;
        ordinal: number;
        charStart: number;
        charEnd: number;
      };
      expect(chunk.id).toBe(`${path}#${ordinal}`);
      expect(chunk.source).toBe(path);
      const text = await readFile(join(root, path), "utf8");
      expect(text.slice(charStart, charEnd).replace(/\r\n/g, "\n").trim()).toBe(chunk.text);
    }
  });
});

describe("TC-ADP-024 second connect with unchanged files makes zero embedding calls", () => {
  it("embeds everything once, nothing on restart, and only edited chunks on reindex", async () => {
    const root = await tree({
      "a.md": PARAGRAPH.replace("30", "60"),
      "b.md": `${PARAGRAPH}\n\n${PARAGRAPH.toUpperCase()}`,
      "c.txt": "Tiny.",
    });
    const first = counting();
    const { adapter: cold, cachePath } = await connect(root, {}, { embeddings: first.provider });
    const chunkCount = (await cold.search("q", { topK: 50, threshold: 0, includeRejected: true }))
      .length;
    expect(new Set(first.embedded).size).toBe(chunkCount);
    expect(JSON.parse(await readFile(cachePath, "utf8")).entries).toBeTypeOf("object");

    const second = counting();
    const warm = new FileDirectoryAdapter({
      embeddings: second.provider,
      cache: new EmbeddingCache({ path: cachePath }),
      cwd: "/",
    });
    await warm.connect({ id: "docs", kind: "file-directory", options: { root } });
    expect(second.embedded).toEqual([]);

    await writeFile(
      join(root, "a.md"),
      "Refunds now take 14 days. Contact support with your order number to start one.",
    );
    await warm.reindex();
    expect(second.embedded).toEqual([
      "Refunds now take 14 days. Contact support with your order number to start one.",
    ]);
    const after = await warm.search("q", { topK: 50, threshold: 0, includeRejected: true });
    expect(after.find((c) => c.id === "a.md#0")?.text).toMatch(/14 days/);
  });

  it("resolves a relative root against the configured base directory", async () => {
    const root = await tree({ "docs/a.md": PARAGRAPH });
    const { adapter } = await connect("docs", {}, { cwd: root });
    expect(await sources(adapter)).toEqual(["a.md"]);
  });
});
