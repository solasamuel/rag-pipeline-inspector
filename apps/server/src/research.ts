import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { RemotePipelineAdapter } from "@rpi/core";
import type { VectorStoreAdapter } from "@rpi/core";
import { TEST_CORPUS_SENTINEL, ValidationError } from "@rpi/shared";
import type { Config } from "./config";

/** A target that passed the test-corpus check (§20.1). */
export interface ResearchTarget {
  adapterId: string;
  kind: "file-directory" | "remote-pipeline";
  /** The local seeded directory: planting writes under it and nowhere else. */
  root: string;
  corpusId?: string;
}

const SEEDED_TEST = "seeded-test";

const pathFrom = (config: Config, path: string) =>
  isAbsolute(path) ? path : resolve(config.baseDir, path);

/**
 * Reads the sentinel in `root`: undefined when absent, else the optional corpus id it holds.
 * The file is empty or JSON like `{ "corpusId": "…" }`.
 */
export async function readSentinel(root: string): Promise<{ corpusId?: string } | undefined> {
  let text: string;
  try {
    text = await readFile(join(root, TEST_CORPUS_SENTINEL), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (text.trim() === "") return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const { corpusId } = parsed as { corpusId?: unknown };
      if (corpusId === undefined) return {};
      if (typeof corpusId === "string" && corpusId.length > 0) return { corpusId };
    }
  } catch {
    // Reported below.
  }
  throw new ValidationError(
    `${TEST_CORPUS_SENTINEL} must be empty or JSON like { "corpusId": "…" }`,
  );
}

/**
 * Refuses any target that is not marked as a seeded test corpus, naming what is missing (§20.1).
 * A file-directory target is checked from its configuration, without connecting; a remote target
 * is connected (health only) so its declaration can be compared with the local sentinel.
 */
export async function checkResearchTarget(
  config: Config,
  adapterId: string,
  getAdapter: (id: string) => Promise<VectorStoreAdapter>,
): Promise<ResearchTarget> {
  const adapter = config.adapters.find((a) => a.id === adapterId);
  // An unknown id gets the registry's ADAPTER_NOT_FOUND.
  if (!adapter) {
    await getAdapter(adapterId);
    throw new Error(`Adapter "${adapterId}" is not configured`);
  }
  const notMarked = (where: string) =>
    new ValidationError(
      `Adapter "${adapterId}" is not a marked test corpus: ${TEST_CORPUS_SENTINEL} is missing from ${where}`,
    );

  if (adapter.kind === "file-directory") {
    const root = pathFrom(config, String((adapter.options as { root?: unknown }).root ?? ""));
    const sentinel = await readSentinel(root);
    if (!sentinel) throw notMarked("its root");
    return { adapterId, kind: "file-directory", root, ...sentinel };
  }

  if (adapter.kind === "remote-pipeline") {
    const corpusRoot = config.research.corpusRoot;
    if (corpusRoot === undefined) {
      throw new ValidationError(
        `Adapter "${adapterId}": research.corpusRoot is not set; a remote-pipeline target needs the local seeded directory it indexes`,
      );
    }
    const root = pathFrom(config, corpusRoot);
    const sentinel = await readSentinel(root);
    if (!sentinel?.corpusId) throw notMarked("research.corpusRoot");
    const connected = await getAdapter(adapterId);
    const declared =
      connected instanceof RemotePipelineAdapter ? connected.declaredCorpus() : undefined;
    if (!declared || declared.kind !== SEEDED_TEST) {
      throw new ValidationError(
        `Adapter "${adapterId}": the remote instance does not declare a seeded test corpus`,
      );
    }
    if (declared.id !== sentinel.corpusId) {
      throw new ValidationError(
        `Adapter "${adapterId}": the remote instance declares corpus "${declared.id}", but the local sentinel holds "${sentinel.corpusId}"`,
      );
    }
    return { adapterId, kind: "remote-pipeline", root, corpusId: declared.id };
  }

  throw new ValidationError(
    `Adapter "${adapterId}" (${adapter.kind}) cannot be a research target: only file-directory and remote-pipeline adapters can`,
  );
}
