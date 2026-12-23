import { classifyEndpoint } from "@rpi/core";
import { generationKindOf } from "@rpi/shared";
import type { EndpointClass } from "@rpi/shared";
import type { z } from "zod";
import type { ConfigSchema } from "./config";

type ParsedConfig = z.infer<typeof ConfigSchema>;

/** An endpoint that receives queries, chunks, prompts or responses (ARCHITECTURE §12.8.3). */
export interface ContentEndpoint {
  /** A provider id or an adapter id; never a URL. */
  id: string;
  role: "generation" | "embeddings" | "retrieval";
  endpointClass: EndpointClass;
  /** Where it is, for start-up messages only: a host or a service name. */
  where: string;
  /** Config path a start-up issue points at. */
  path: (string | number)[];
}

const STORE_URL_KINDS = new Set(["remote-pipeline", "chroma", "supabase"]);

/** "claude-sonnet-5-5" → "claude:claude-sonnet-5-5"; ids with a kind are kept. */
export const canonicalProviderId = (id: string) => (id.includes(":") ? id : `claude:${id}`);

function classify(
  url: string,
  privateHosts: readonly string[],
): { cls: EndpointClass; host: string } | undefined {
  try {
    const parsed = new URL(url);
    return { cls: classifyEndpoint(parsed, privateHosts), host: parsed.host };
  } catch {
    // Invalid or link-local URLs are refused by the endpoint checks with a better message.
    return undefined;
  }
}

/**
 * Every endpoint that receives content, classified by URL alone (§12.8.1): the generation
 * provider, each adapter's embedding provider, and remote pipeline, Chroma and Supabase URLs.
 * Offline providers (fake embeddings) and local stores have no endpoint and are not listed.
 */
export function contentEndpoints(config: ParsedConfig, model = config.model): ContentEndpoint[] {
  const endpoints: ContentEndpoint[] = [];
  const hosts = config.privateHosts;
  const providerId = canonicalProviderId(model);
  const chat = config.generationProviders["openai-chat"];
  if (generationKindOf(model) === "claude") {
    endpoints.push({
      id: providerId,
      role: "generation",
      endpointClass: "public",
      where: "Claude API",
      path: ["model"],
    });
  } else if (generationKindOf(model) === "openai-chat" && chat) {
    const found = classify(chat.baseURL, hosts);
    if (found) {
      endpoints.push({
        id: providerId,
        role: "generation",
        endpointClass: found.cls,
        where: found.host,
        path: ["generationProviders", "openai-chat", "baseURL"],
      });
    }
  }
  config.adapters.forEach((adapter, i) => {
    const url = adapter.options.url;
    if (STORE_URL_KINDS.has(adapter.kind) && typeof url === "string") {
      const found = classify(url, hosts);
      if (found) {
        endpoints.push({
          id: adapter.id,
          role: "retrieval",
          endpointClass: found.cls,
          where: found.host,
          path: ["adapters", i, "options", "url"],
        });
      }
    }
    if (adapter.kind === "remote-pipeline") return;
    const embedding = adapter.embeddingProvider ?? config.embeddings;
    const kind = embedding.includes(":") ? embedding.slice(0, embedding.indexOf(":")) : embedding;
    const at = ["adapters", i, "embeddingProvider"];
    if (kind === "voyage") {
      endpoints.push({
        id: adapter.id,
        role: "embeddings",
        endpointClass: "public",
        where: `Voyage AI (${embedding})`,
        path: at,
      });
    } else if (kind === "openai") {
      const found = classify(config.openaiBaseUrl ?? "https://api.openai.com/v1", hosts);
      if (found) {
        endpoints.push({
          id: adapter.id,
          role: "embeddings",
          endpointClass: found.cls,
          where: `${found.host} (${embedding})`,
          path: at,
        });
      }
    }
  });
  return endpoints;
}

/** The start-up message for a public endpoint under local-only mode. */
export function localOnlyProblem(endpoint: ContentEndpoint, research = false): string {
  // Research mode forces local-only on (§20.1), so the message says why it is on.
  const why = research ? "research mode turns localOnly on" : "localOnly is on";
  switch (endpoint.role) {
    case "generation":
      return `${why}, but the generation provider ${endpoint.id} is a public endpoint (${endpoint.where})`;
    case "retrieval":
      return `${why}, but adapter "${endpoint.id}" sends content to ${endpoint.where}, a public endpoint`;
    case "embeddings":
      return `${why}, but adapter "${endpoint.id}" embeds with ${endpoint.where}, a public endpoint`;
  }
}
