/** Metadata keys that name a chunk's source, in precedence order (ARCHITECTURE §7.2). */
const SOURCE_KEYS = ["source", "filename", "url", "doc_id"] as const;

/** A chunk's display source from its metadata, falling back to the chunk id. */
export function resolveSource(id: string, metadata: Record<string, unknown>): string {
  for (const key of SOURCE_KEYS) {
    const value = metadata[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return id;
}
