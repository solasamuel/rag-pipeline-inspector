import { InspectionPayloadSchema, READABLE_SCHEMA_VERSIONS, RESEARCH_BANNER } from "@rpi/shared";
import type { InspectionPayload } from "@rpi/shared";

/** Exports are a few hundred KB; anything this large is not one. */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export type ImportResult = { ok: true; payload: InspectionPayload } | { ok: false; reason: string };

const pad = (n: number) => String(n).padStart(2, "0");

/** rag-inspection-YYYYMMDD-HHMMSS.json, in UTC. */
export function exportFileName(date: Date): string {
  const d = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
  const t = `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `rag-inspection-${d}-${t}.json`;
}

/**
 * Starts a download of the payload as JSON. Payloads never contain API keys (ARCHITECTURE §12.2).
 * In research mode the banner is written into the file (§20.1); importing ignores it.
 */
export function downloadInspection(
  payload: InspectionPayload,
  now = new Date(),
  { research = false }: { research?: boolean } = {},
) {
  const body = research ? { ...payload, research: RESEARCH_BANNER } : payload;
  downloadBlob(
    new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }),
    exportFileName(now),
  );
}

/** Saves a blob under a file name through a temporary link. */
export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Validates an exported file against the payload schema; never throws. */
export async function parseInspectionFile(file: File): Promise<ImportResult> {
  if (file.size > MAX_IMPORT_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return {
      ok: false,
      reason: `The file is ${mb} MB; the limit is ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`,
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return { ok: false, reason: "The file is not valid JSON." };
  }
  const { kind, schemaVersion: version } = (data ?? {}) as {
    kind?: unknown;
    schemaVersion?: unknown;
  };
  // Other files the inspector writes carry the same version number and say what they are.
  if (kind !== undefined) {
    return {
      ok: false,
      reason: `This is a ${JSON.stringify(kind)} file, not an inspection export.`,
    };
  }
  if (
    version !== undefined &&
    !(READABLE_SCHEMA_VERSIONS as readonly unknown[]).includes(version)
  ) {
    const read = READABLE_SCHEMA_VERSIONS.map((v) => `"${v}"`).join(" and ");
    return {
      ok: false,
      reason: `Unsupported export version ${JSON.stringify(version)}; this inspector reads versions ${read}.`,
    };
  }
  const parsed = InspectionPayloadSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return { ok: false, reason: `Not an inspection export: ${issues}` };
  }
  return { ok: true, payload: parsed.data as InspectionPayload };
}
