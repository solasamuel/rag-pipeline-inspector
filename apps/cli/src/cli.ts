import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "@rpi/server/main";

// Replaced at build time with the package version.
declare const __VERSION__: string;

// The build copies the web UI and the sample store next to this file.
const here = dirname(fileURLToPath(import.meta.url));

const { exitCode } = await main({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  version: __VERSION__,
  webRoot: join(here, "web"),
  samplePath: join(here, "fixtures", "sample.json"),
});
if (exitCode !== undefined) process.exit(exitCode);
