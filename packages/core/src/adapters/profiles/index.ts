import { jalingoV1 } from "./jalingo-v1";
import type { RemotePipelineProfile } from "./types";

export * from "./types";
export { jalingoV1 };

/** Every profile this build speaks; adding one is one file and one entry here. */
export const REMOTE_PROFILES: Readonly<Record<string, RemotePipelineProfile>> = {
  [jalingoV1.id]: jalingoV1,
};

export function getRemoteProfile(id: string): RemotePipelineProfile | undefined {
  return Object.hasOwn(REMOTE_PROFILES, id) ? REMOTE_PROFILES[id] : undefined;
}
