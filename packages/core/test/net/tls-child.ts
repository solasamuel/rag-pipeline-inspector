// Run in a child process started with NODE_EXTRA_CA_CERTS (TC-RMT-027): Node reads that variable
// once at start-up, so the test process itself cannot set it.
import { createGuardedFetch } from "../../src/net/guarded-fetch";

const [baseUrl] = process.argv.slice(2);
const guarded = createGuardedFetch({
  baseUrl: baseUrl!,
  maxResponseBytes: 65_536,
  timeoutMs: 5000,
});
guarded
  .request({ path: "/health" })
  .then(async (response) =>
    console.log(JSON.stringify({ status: response.status, body: await response.json() })),
  )
  .catch((error: { rule?: string; message: string }) => {
    console.log(JSON.stringify({ rule: error.rule, message: error.message }));
  });
