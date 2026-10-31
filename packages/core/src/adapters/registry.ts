import { AdapterError, AppError } from "@rpi/shared";
import type { AdapterConfig, AdapterKind } from "@rpi/shared";
import type { AdapterCapabilities, VectorStoreAdapter } from "./types";

export type AdapterFactory = (config: AdapterConfig) => VectorStoreAdapter;
export type AdapterStatus = "unconnected" | "connecting" | "connected" | "error";

export interface AdapterSummary {
  id: string;
  kind: AdapterKind;
  name?: string;
  status: AdapterStatus;
  capabilities?: AdapterCapabilities;
  error?: string;
}

interface Entry {
  config: AdapterConfig;
  status: AdapterStatus;
  adapter?: VectorStoreAdapter;
  pending?: Promise<VectorStoreAdapter>;
  error?: string;
}

/** Holds configured adapters by id and connects each lazily, once. */
export class AdapterRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(
    configs: readonly AdapterConfig[],
    private readonly factories: Partial<Record<AdapterKind, AdapterFactory>>,
  ) {
    for (const config of configs) this.entries.set(config.id, { config, status: "unconnected" });
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  list(): AdapterSummary[] {
    return [...this.entries.values()].map(({ config, status, adapter, error }) => ({
      id: config.id,
      kind: config.kind,
      status,
      ...(adapter ? { name: adapter.name, capabilities: adapter.capabilities() } : {}),
      ...(error ? { error } : {}),
    }));
  }

  get(id: string): Promise<VectorStoreAdapter> {
    const entry = this.entries.get(id);
    if (!entry) {
      return Promise.reject(
        new AdapterError(
          "ADAPTER_NOT_FOUND",
          `No adapter with id "${id}". Available: ${this.ids().join(", ")}`,
        ),
      );
    }
    if (entry.adapter && entry.status === "connected") return Promise.resolve(entry.adapter);
    entry.pending ??= this.connect(entry);
    return entry.pending;
  }

  /** Drops any existing connection and connects again. */
  async reconnect(id: string): Promise<VectorStoreAdapter> {
    const entry = this.entries.get(id);
    if (entry && !entry.pending) {
      await entry.adapter?.dispose?.();
      delete entry.adapter;
      entry.status = "unconnected";
    }
    return this.get(id);
  }

  private async connect(entry: Entry): Promise<VectorStoreAdapter> {
    const { config } = entry;
    entry.status = "connecting";
    try {
      const factory = this.factories[config.kind];
      if (!factory) {
        throw new AdapterError(
          "ADAPTER_CONNECT_FAILED",
          `The ${config.kind} adapter is not available in this version`,
          {
            adapterKind: config.kind,
          },
        );
      }
      const adapter = factory(config);
      await adapter.connect(config);
      entry.adapter = adapter;
      entry.status = "connected";
      delete entry.error;
      return adapter;
    } catch (cause) {
      const error =
        cause instanceof AppError
          ? cause
          : new AdapterError(
              "ADAPTER_CONNECT_FAILED",
              `Could not connect adapter "${config.id}": ${(cause as Error).message}`,
              {
                adapterKind: config.kind,
                cause,
              },
            );
      entry.status = "error";
      entry.error = error.message;
      throw error;
    } finally {
      delete entry.pending;
    }
  }
}
