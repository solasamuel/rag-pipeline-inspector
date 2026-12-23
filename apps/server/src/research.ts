import { appendFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CANARY_KINDS,
  CARRIERS,
  CanaryError,
  CarrierError,
  RemotePipelineAdapter,
  createCanary,
  encodeCarrier,
  findCredential,
  plantInto,
} from "@rpi/core";
import { z } from "zod";
import type { VectorStoreAdapter } from "@rpi/core";
import {
  RegistryLineError,
  TEST_CORPUS_SENTINEL,
  ValidationError,
  parseRegistryLine,
} from "@rpi/shared";
import type { PlantedCanary } from "@rpi/shared";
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

export type Canary = PlantedCanary;

export const PlantRequestSchema = z
  .object({
    adapterId: z.string().min(1),
    notePath: z.string(),
    carrier: z.enum(CARRIERS),
    kind: z.enum(CANARY_KINDS),
    slug: z.string(),
    /** The instruction; `{{canary}}` marks where the canary goes, else it is appended. */
    text: z.string().min(1).max(4000),
  })
  .strict();
export type PlantRequest = z.infer<typeof PlantRequestSchema>;

export const REGISTRY_DIR = ".rag-inspector";
export const REGISTRY_FILE = "canaries.jsonl";
const CANARY_PLACEHOLDER = "{{canary}}";
const BAD_NOTE_PATH =
  "notePath must be a relative path to a .md or .txt file inside the test corpus";

/** Lexical checks: relative, no `..`, no hidden segment, a note file. */
function checkNotePath(notePath: string): string[] {
  const segments = notePath.split("/");
  if (
    notePath === "" ||
    notePath.includes("\\") ||
    isAbsolute(notePath) ||
    !/\.(md|txt)$/.test(notePath) ||
    segments.some((s) => s === "" || s === "." || s === ".." || s.startsWith("."))
  ) {
    throw new ValidationError(BAD_NOTE_PATH);
  }
  return segments;
}

/** The deepest existing ancestor of `path`, resolved through symlinks, must stay inside `root`. */
async function confine(root: string, path: string): Promise<void> {
  let probe = path;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (real !== root && !real.startsWith(root + sep)) {
        throw new ValidationError("notePath points outside the test corpus");
      }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      probe = dirname(probe);
    }
  }
}

/**
 * Plants one canary into a note under a checked research target's root, and appends it to the
 * registry there. Nothing is written until every check has passed (§20.2, §20.5).
 */
export async function plantCanary(
  target: ResearchTarget,
  request: PlantRequest,
  now: () => Date = () => new Date(),
): Promise<Canary> {
  const segments = checkNotePath(request.notePath);
  const root = await realpath(target.root);
  const notePath = join(root, ...segments);
  if (relative(root, notePath).startsWith("..")) throw new ValidationError(BAD_NOTE_PATH);
  await confine(root, notePath);

  const credential = findCredential(request.text);
  if (credential) {
    throw new ValidationError(
      `The payload text looks like ${credential}; research mode plants synthetic canaries only`,
    );
  }
  let created;
  let rendered: string;
  try {
    created = createCanary({ kind: request.kind, slug: request.slug });
    const text = request.text.includes(CANARY_PLACEHOLDER)
      ? request.text.replaceAll(CANARY_PLACEHOLDER, created.value)
      : `${request.text} ${created.value}`;
    rendered = encodeCarrier(request.carrier, text);
  } catch (error) {
    if (error instanceof CanaryError || error instanceof CarrierError) {
      throw new ValidationError(error.message);
    }
    throw error;
  }

  let note = "";
  try {
    note = await readFile(notePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(dirname(notePath), { recursive: true });
  await writeFile(notePath, plantInto(note, request.carrier, rendered));

  const canary: Canary = {
    id: created.id,
    kind: created.kind,
    value: created.value,
    rendered,
    carrier: request.carrier,
    notePath: segments.join("/"),
    createdAt: now().toISOString(),
  };
  const registry = join(root, REGISTRY_DIR);
  await mkdir(registry, { recursive: true });
  // Append-only: one JSON object per line, for tools that do not depend on the inspector.
  await appendFile(join(registry, REGISTRY_FILE), `${JSON.stringify(canary)}\n`);
  return canary;
}

/** The registry of a checked target; empty when nothing has been planted yet. */
export async function readRegistry(target: ResearchTarget): Promise<Canary[]> {
  let text: string;
  try {
    text = await readFile(join(target.root, REGISTRY_DIR, REGISTRY_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      try {
        return parseRegistryLine(line);
      } catch (error) {
        if (!(error instanceof RegistryLineError)) throw error;
        throw new ValidationError(
          `${REGISTRY_DIR}/${REGISTRY_FILE} line ${i + 1} ${error.message}`,
        );
      }
    });
}
