import type { AdapterCapabilities, SelectionRule } from "./types";

/** The rule that decides which chunks are accepted. An adapter that names none selects by threshold. */
export const selectionOf = (
  capabilities: Pick<AdapterCapabilities, "selection"> | undefined,
): SelectionRule => capabilities?.selection ?? "threshold";

/** Who embeds the query. An adapter that does not say leaves it to the inspector. */
export const queryEmbeddingOf = (
  capabilities: Pick<AdapterCapabilities, "queryEmbedding"> | undefined,
): "inspector" | "remote" => capabilities?.queryEmbedding ?? "inspector";
