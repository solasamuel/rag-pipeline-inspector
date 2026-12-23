// Pure, so they live in @rpi/shared where the web UI can use them too.
export {
  BEACON_HOST,
  CANARY_ID_PATTERN,
  CANARY_KINDS,
  CanaryError,
  checkSyntheticSecret,
  createCanary,
  findCredential,
} from "@rpi/shared";
export type { CanaryKind, CreatedCanary, SecretCheck } from "@rpi/shared";
