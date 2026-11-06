import { InspectionPayloadSchema } from "@rpi/shared";
import type { InspectionPayload } from "@rpi/shared";

export const HISTORY_KEY = "rpi.history";

export interface HistoryEntry {
  payload: InspectionPayload;
  savedAt: string;
}

export interface HistoryResult {
  /** Saved inspections, newest first. */
  entries: HistoryEntry[];
  /** Something the user should know, e.g. entries discarded or not saved. */
  notice?: string;
}

export interface HistoryStoreOptions {
  /** undefined when the browser offers no storage (private mode, sandboxed frames). */
  storage: Storage | undefined;
  maxEntries?: number;
  /** Limit on the saved JSON's length; localStorage allows roughly 5 MB per origin. */
  maxBytes?: number;
  now?: () => Date;
}

function parseEntry(item: unknown): HistoryEntry | undefined {
  const { payload, savedAt } = (item ?? {}) as { payload?: unknown; savedAt?: unknown };
  if (typeof savedAt !== "string") return undefined;
  const parsed = InspectionPayloadSchema.safeParse(payload);
  return parsed.success ? { payload: parsed.data as InspectionPayload, savedAt } : undefined;
}

const isQuotaError = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");

/**
 * Last 10 inspections in localStorage (ARCHITECTURE §13, D-12): newest first, oldest evicted
 * first, kept under a size limit, and validated against the payload schema on load.
 */
export function createHistoryStore({
  storage,
  maxEntries = 10,
  maxBytes = 5_000_000,
  now = () => new Date(),
}: HistoryStoreOptions) {
  const serialise = (entries: HistoryEntry[]) => JSON.stringify({ version: 1, entries });

  function read(): HistoryResult {
    if (!storage) return { entries: [] };
    const raw = storage.getItem(HISTORY_KEY);
    if (raw === null) return { entries: [] };
    let stored: unknown;
    try {
      stored = JSON.parse(raw);
    } catch {
      storage.removeItem(HISTORY_KEY);
      return { entries: [], notice: "Saved history could not be read and was cleared." };
    }
    const list = (stored as { entries?: unknown })?.entries;
    if (!Array.isArray(list)) {
      storage.removeItem(HISTORY_KEY);
      return { entries: [], notice: "Saved history could not be read and was cleared." };
    }
    const entries = list.flatMap((item) => parseEntry(item) ?? []);
    const discarded = list.length - entries.length;
    return discarded === 0
      ? { entries }
      : {
          entries,
          notice: `${discarded} saved ${discarded === 1 ? "inspection was" : "inspections were"} discarded: invalid or from an older version.`,
        };
  }

  /** Saves as many of the newest entries as fit; returns what was saved. */
  function write(entries: HistoryEntry[]): HistoryEntry[] | undefined {
    let kept = entries.slice(0, maxEntries);
    while (kept.length > 0 && serialise(kept).length > maxBytes) kept = kept.slice(0, -1);
    while (kept.length > 0) {
      try {
        storage!.setItem(HISTORY_KEY, serialise(kept));
        return kept;
      } catch (error) {
        if (!isQuotaError(error)) throw error;
        kept = kept.slice(0, -1);
      }
    }
    return undefined;
  }

  return {
    load: read,

    add(payload: InspectionPayload): HistoryResult {
      if (!storage) {
        return { entries: [], notice: "History is not available: this browser blocks storage." };
      }
      const previous = read().entries.filter((e) => e.payload.id !== payload.id);
      const entry: HistoryEntry = { payload, savedAt: now().toISOString() };
      if (serialise([entry]).length > maxBytes) {
        return { entries: previous, notice: "This inspection is too large to save in history." };
      }
      const saved = write([entry, ...previous]);
      if (!saved || saved[0] !== entry) {
        return {
          entries: read().entries,
          notice: "This inspection was not saved: browser storage is full.",
        };
      }
      return { entries: saved };
    },

    clear() {
      storage?.removeItem(HISTORY_KEY);
    },
  };
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;

/** localStorage, or undefined where touching it throws. */
export function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}
