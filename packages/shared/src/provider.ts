import type { InspectionPayload } from "./types";

/** The kind of a generation provider id; an id without `kind:` is a Claude model id (§19.1). */
export const generationKindOf = (id: string): string =>
  id.includes(":") ? id.slice(0, id.indexOf(":")) : "claude";

/** The provider a run used: metadata.generation, else the model it asked for. */
export const generationProviderOf = (payload: InspectionPayload): string =>
  payload.metadata.generation?.providerId ?? payload.request.model;
