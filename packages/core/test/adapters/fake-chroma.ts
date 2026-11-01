import type { ChromaClientLike, ChromaCollectionLike, ChromaQueryArgs } from "../../src";

export type ChromaSpace = "l2" | "cosine" | "ip";

export interface FakeRecord {
  id: string;
  document: string;
  embedding: number[];
  metadata: Record<string, unknown> | null;
}

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);

/** Chroma's distance for each hnsw space: squared L2, 1 − cosine, 1 − dot. */
function distance(space: ChromaSpace, a: number[], b: number[]): number {
  switch (space) {
    case "l2":
      return a.reduce((sum, x, i) => sum + (x - b[i]!) ** 2, 0);
    case "cosine":
      return 1 - dot(a, b) / (Math.hypot(...a) * Math.hypot(...b));
    case "ip":
      return 1 - dot(a, b);
  }
}

export interface FakeCollectionInit {
  name: string;
  records: FakeRecord[];
  /** Where the space is declared: legacy metadata, the newer configuration, or nowhere (l2). */
  space?: ChromaSpace;
  declaredIn?: "metadata" | "configuration";
}

export class FakeChromaCollection implements ChromaCollectionLike {
  readonly name: string;
  readonly metadata: Record<string, unknown> | undefined;
  readonly configuration: { hnsw?: { space?: string | null } | null };
  readonly queries: ChromaQueryArgs[] = [];
  private readonly space: ChromaSpace;
  private readonly records: FakeRecord[];

  constructor({ name, records, space, declaredIn = "metadata" }: FakeCollectionInit) {
    this.name = name;
    this.records = records;
    this.space = space ?? "l2";
    this.metadata = space && declaredIn === "metadata" ? { "hnsw:space": space } : undefined;
    this.configuration = space && declaredIn === "configuration" ? { hnsw: { space } } : {};
  }

  async query(args: ChromaQueryArgs) {
    this.queries.push(args);
    const vector = args.queryEmbeddings?.[0];
    if (!vector) throw new Error("fake chroma only supports queryEmbeddings");
    const expected = this.records[0]?.embedding.length ?? vector.length;
    if (vector.length !== expected) {
      throw Object.assign(
        new Error(
          `Collection expecting embedding with dimension of ${expected}, got ${vector.length}`,
        ),
        { name: "ChromaClientError" },
      );
    }
    const rows = this.records
      .map((r) => ({ r, d: distance(this.space, vector, r.embedding) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, args.nResults);
    return {
      ids: [rows.map(({ r }) => r.id)],
      documents: [rows.map(({ r }) => r.document)],
      metadatas: [rows.map(({ r }) => r.metadata)],
      distances: [rows.map(({ d }) => d)],
    };
  }
}

export class FakeChromaClient implements ChromaClientLike {
  readonly collections: Map<string, FakeChromaCollection>;

  constructor(
    collections: FakeChromaCollection[],
    private readonly reachable = true,
  ) {
    this.collections = new Map(collections.map((c) => [c.name, c]));
  }

  async heartbeat() {
    if (!this.reachable) {
      throw Object.assign(new Error("Failed to connect to chromadb"), {
        name: "ChromaConnectionError",
      });
    }
    return Date.now();
  }

  async listCollections() {
    return [...this.collections.values()];
  }

  async getCollection({ name }: { name: string }) {
    const collection = this.collections.get(name);
    if (!collection) {
      throw Object.assign(new Error(`Collection [${name}] does not exist`), {
        name: "ChromaNotFoundError",
      });
    }
    return collection;
  }
}
